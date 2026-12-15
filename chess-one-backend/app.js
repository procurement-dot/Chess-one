// Entry point for cPanel Application Manager (Phusion Passenger)
require("dns").setDefaultResultOrder("ipv4first");
const { server } = require("./src/server");
const config = require("./src/config/env");

if (!server.listening) {
  server.listen(config.PORT, () => {
    console.log(`ChessOne Server listening on port ${config.PORT}`);
  });
}

module.exports = server;
