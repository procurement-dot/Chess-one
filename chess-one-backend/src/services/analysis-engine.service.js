const readline = require("readline");
const { spawn } = require("child_process");
const { findEngine } = require("stockfish");
const { Chess } = require("chess.js");

/**
 * AnalysisEngineService
 * Dedicated Stockfish engine process strictly reserved for game review / position analysis.
 * Operates in a separate process from the bot pool so reviews never slow down bot games.
 */
class AnalysisEngineService {
  constructor() {
    this.enginePath = null;
    this.child = null;
    this.rl = null;
    this.isReady = false;
    this.initPromise = null;
    this.isShuttingDown = false;

    this.queue = [];
    this.isProcessing = false;
    this.activeSearch = null;
    this.readyCallback = null;
    this.currentMultiPv = null;
  }

  /**
   * Lazily start the Stockfish engine process
   */
  async _startEngine() {
    if (this.isReady && this.child && !this.child.killed) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = new Promise((resolve, reject) => {
      try {
        this._killProcess();

        if (!this.enginePath) {
          this.enginePath = findEngine("lite-single");
        }

        console.log("[AnalysisEngine] Spawning Stockfish review engine process...");
        this.child = spawn(process.execPath, [this.enginePath], {
          stdio: ["pipe", "pipe", "pipe"],
        });

        this.rl = readline.createInterface({ input: this.child.stdout });

        const onInitLine = (line) => {
          if (line === "uciok") {
            // Full strength configuration for analysis + moderate transposition table
            this._send("setoption name UCI_LimitStrength value false");
            this._send("setoption name Skill Level value 20");
            this._send("setoption name Hash value 32");
            this._send("isready");
          } else if (line === "readyok") {
            this.isReady = true;
            this.rl.removeListener("line", onInitLine);
            this.rl.on("line", (l) => this._onOutputLine(l));
            console.log("[AnalysisEngine] Stockfish review engine ready.");
            resolve();
          }
        };

        this.rl.on("line", onInitLine);

        this.child.on("error", (err) => {
          console.error("[AnalysisEngine] Process error:", err);
          this._handleProcessFailure(err);
          reject(err);
        });

        this.child.on("exit", (code, signal) => {
          if (!this.isShuttingDown) {
            console.warn(`[AnalysisEngine] Process exited (code=${code}, signal=${signal})`);
          }
          this._handleProcessFailure(new Error(`Process exited with code ${code}`));
        });

        this._send("uci");
      } catch (err) {
        console.error("[AnalysisEngine] Failed to spawn engine:", err);
        this._killProcess();
        reject(err);
      }
    }).finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  /**
   * Internal helper to send commands to Stockfish stdin
   */
  _send(cmd) {
    if (this.child && this.child.stdin && !this.child.stdin.destroyed) {
      this.child.stdin.write(`${cmd}\n`);
    }
  }

  /**
   * Handle engine stdout output line by line
   */
  _onOutputLine(line) {
    if (line === "readyok" && this.readyCallback) {
      const cb = this.readyCallback;
      this.readyCallback = null;
      cb();
      return;
    }

    if (!this.activeSearch) return;

    // Ignore bound lines (upperbound / lowerbound)
    if (line.includes("upperbound") || line.includes("lowerbound")) {
      return;
    }

    if (line.startsWith("info ") && line.includes(" multipv ") && line.includes(" score ")) {
      const depthMatch = line.match(/\bdepth\s+(\d+)\b/);
      const multipvMatch = line.match(/\bmultipv\s+(\d+)\b/);
      const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)\b/);
      const pvMatch = line.match(/\bpv\s+(.+)$/);

      if (depthMatch && multipvMatch && scoreMatch && pvMatch) {
        const d = parseInt(depthMatch[1], 10);
        const mpv = parseInt(multipvMatch[1], 10);
        const scoreType = scoreMatch[1];
        const scoreVal = parseInt(scoreMatch[2], 10);
        const pv = pvMatch[1].trim().split(/\s+/);

        const current = this.activeSearch.linesMap.get(mpv);
        // Keep the line from the DEEPEST depth seen
        if (!current || d >= current.depth) {
          this.activeSearch.linesMap.set(mpv, {
            depth: d,
            multipv: mpv,
            scoreType,
            scoreVal,
            pv,
          });
        }
      }
    } else if (line.startsWith("bestmove")) {
      const search = this.activeSearch;
      this.activeSearch = null;

      if (search.searchTimer) clearTimeout(search.searchTimer);
      if (search.stopTimer) clearTimeout(search.stopTimer);

      if (search.isTimeout) {
        search.reject(new Error("ANALYSIS_TIMEOUT"));
        return;
      }

      // Convert captured lines to sorted return format
      const rawLines = Array.from(search.linesMap.values()).sort(
        (a, b) => a.multipv - b.multipv
      );

      const depthReached =
        search.linesMap.get(1)?.depth ||
        (rawLines[0]?.depth ?? search.requestedDepth);

      const lines = rawLines.map((l, index) => {
        const uci = l.pv[0];
        let san = uci;
        try {
          const tempChess = new Chess(search.fen);
          const from = uci.substring(0, 2);
          const to = uci.substring(2, 4);
          const promotion = uci.length > 4 ? uci[4].toLowerCase() : undefined;
          const moveObj = tempChess.move({ from, to, promotion });
          if (moveObj && moveObj.san) {
            san = moveObj.san;
          }
        } catch {}

        let cp = null;
        let mate = null;

        if (l.scoreType === "cp") {
          // Normalise score to White's perspective: negate if black's turn
          cp = search.sideToMove === "b" ? -l.scoreVal : l.scoreVal;
          mate = null;
        } else if (l.scoreType === "mate") {
          // Normalise mate to White's perspective
          mate = search.sideToMove === "b" ? -l.scoreVal : l.scoreVal;
          // Compute numeric cp for maths: cp = sign(mate) * (10000 - abs(mate) * 10)
          cp = Math.sign(mate) * (10000 - Math.abs(mate) * 10);
        }

        return {
          rank: index + 1,
          uci,
          san,
          cp,
          mate,
          pv: l.pv,
        };
      });

      search.resolve({
        fen: search.fen,
        depth: depthReached,
        sideToMove: search.sideToMove,
        lines,
      });
    }
  }

  /**
   * Handle unexpected engine process exits or errors
   */
  _handleProcessFailure(err) {
    this.isReady = false;
    if (this.readyCallback) {
      const cb = this.readyCallback;
      this.readyCallback = null;
      cb(err);
    }
    if (this.activeSearch) {
      const s = this.activeSearch;
      this.activeSearch = null;
      if (s.searchTimer) clearTimeout(s.searchTimer);
      if (s.stopTimer) clearTimeout(s.stopTimer);
      s.reject(err || new Error("ENGINE_CRASHED"));
    }
    this._killProcess();
  }

  /**
   * Terminate child process and cleanup stream listeners
   */
  _killProcess() {
    if (this.child) {
      try {
        this.child.kill();
      } catch {}
      this.child = null;
    }
    if (this.rl) {
      try {
        this.rl.close();
      } catch {}
      this.rl = null;
    }
    this.isReady = false;
    this.currentMultiPv = null;
  }

  /**
   * Internal worker executing a single analysis search
   */
  async _runAnalysis(fen, options = {}) {
    const depth = options.depth !== undefined ? options.depth : 14;
    const multiPv = options.multiPv !== undefined ? options.multiPv : 3;
    const timeoutMs = options.timeoutMs !== undefined ? options.timeoutMs : 15000;

    await this._startEngine();

    const chess = new Chess(fen);
    const sideToMove = chess.turn();

    return new Promise((resolve, reject) => {
      this.activeSearch = {
        fen,
        requestedDepth: depth,
        sideToMove,
        linesMap: new Map(),
        resolve,
        reject,
        isTimeout: false,
        searchTimer: null,
        stopTimer: null,
      };

      // Set search timeout guard
      this.activeSearch.searchTimer = setTimeout(() => {
        if (!this.activeSearch) return;
        this.activeSearch.isTimeout = true;
        this._send("stop");

        this.activeSearch.stopTimer = setTimeout(() => {
          console.warn("[AnalysisEngine] Stop response timeout (1s) exceeded. Killing engine process.");
          this._killProcess();
          if (this.activeSearch) {
            const s = this.activeSearch;
            this.activeSearch = null;
            s.reject(new Error("ANALYSIS_TIMEOUT"));
          }
        }, 1000);
      }, timeoutMs);

      if (this.currentMultiPv === multiPv) {
        this._send(`position fen ${fen}`);
        this._send(`go depth ${depth}`);
      } else {
        // Set multiPv and trigger search once readyok confirms
        this.currentMultiPv = multiPv;
        this.readyCallback = () => {
          this._send(`position fen ${fen}`);
          this._send(`go depth ${depth}`);
        };

        this._send(`setoption name MultiPV value ${multiPv}`);
        this._send("isready");
      }
    });
  }

  /**
   * Serial FIFO queue dispatcher
   */
  async _processQueue() {
    if (this.isProcessing || this.queue.length === 0) {
      return;
    }
    this.isProcessing = true;
    const job = this.queue.shift();

    try {
      const result = await this._runAnalysis(job.fen, job.options);
      job.resolve(result);
    } catch (err) {
      job.reject(err);
    } finally {
      this.isProcessing = false;
      this._processQueue();
    }
  }

  /**
   * Public API: Analyse a chess position with Stockfish
   * @param {string} fen - Standard FEN string
   * @param {object} [options] - Analysis options: { depth = 14, multiPv = 3, timeoutMs = 15000 }
   * @returns {Promise<{ fen: string, depth: number, sideToMove: "w"|"b", lines: Array }>}
   */
  async analysePosition(fen, options = {}) {
    // 1. Validate FEN with chess.js
    let chess;
    try {
      chess = new Chess(fen);
    } catch {
      throw new Error("INVALID_FEN");
    }

    const sideToMove = chess.turn();

    // 2. Terminal game over / checkmate / stalemate: return lines: [] and do not call engine
    if (chess.isGameOver() || chess.moves().length === 0) {
      return {
        fen,
        depth: 0,
        sideToMove,
        lines: [],
      };
    }

    // 3. Queue for single-process FIFO execution
    return new Promise((resolve, reject) => {
      this.queue.push({
        fen,
        options,
        resolve,
        reject,
      });
      this._processQueue();
    });
  }

  /**
   * Terminate the analysis engine process
   */
  async terminate() {
    this.isShuttingDown = true;

    // Reject any queued jobs
    while (this.queue.length > 0) {
      const job = this.queue.shift();
      job.reject(new Error("ENGINE_TERMINATED"));
    }

    if (this.activeSearch) {
      const s = this.activeSearch;
      this.activeSearch = null;
      if (s.searchTimer) clearTimeout(s.searchTimer);
      if (s.stopTimer) clearTimeout(s.stopTimer);
      s.reject(new Error("ENGINE_TERMINATED"));
    }

    if (this.readyCallback) {
      this.readyCallback = null;
    }

    if (this.child && this.child.stdin && !this.child.stdin.destroyed) {
      try {
        this._send("quit");
      } catch {}
    }

    this._killProcess();
    this.isShuttingDown = false;
    console.log("[AnalysisEngine] Analysis engine terminated.");
  }
}

const analysisEngineService = new AnalysisEngineService();
module.exports = analysisEngineService;
