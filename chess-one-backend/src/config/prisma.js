require("dotenv").config();
const { PrismaClient } = require("@prisma/client");
const { PrismaMariaDb } = require("@prisma/adapter-mariadb");

// Supports either individual DB_* vars (safe for special characters in passwords) or DATABASE_URL
const connectionConfig = process.env.DB_HOST
  ? {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      connectionLimit: 10,
    }
  : process.env.DATABASE_URL;

const adapter = new PrismaMariaDb(connectionConfig);
const prisma = new PrismaClient({ adapter });

module.exports = prisma;
