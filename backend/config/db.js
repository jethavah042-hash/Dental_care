/**
 * config/db.js
 * -------------
 * MongoDB Atlas connection using Mongoose.
 *
 * [Gujarati સમજણ]
 * આ file MongoDB Atlas સાથે connection બનાવે છે.
 * connectDB() function async છે — connection સફળ થાય
 * તો log print કરે છે, fail થાય તો process terminate કરે છે.
 * server.js માંથી આ function call કરવામાં આવે છે.
 */

require('./dns');
const mongoose = require("mongoose");
const dns = require("dns");

// The local corporate/ISP DNS server blocks SRV record queries required by
// mongodb+srv:// connection strings. Setting reliable public DNS servers here
// ensures Node.js can always resolve Atlas SRV records. This is safe and does
// not affect any other application DNS lookups outside this process.
dns.setServers(["8.8.8.8", "8.8.4.4", "1.1.1.1"]);

const connectDB = async () => {
  try {
    const isTest = process.env.NODE_ENV === 'test';
    const mongoURI = isTest ? process.env.MONGODB_URI_TEST : process.env.MONGODB_URI;

    if (!mongoURI) {
      throw new Error(
        isTest
          ? "MONGODB_URI_TEST is not defined in environment variables. Please check your .env file."
          : "MONGODB_URI is not defined in environment variables. Please check your .env file."
      );
    }

    const maxAttempts = 3;
    let attempt = 0;
    let conn;
    // Attempt connection using the SRV URI; if SRV DNS fails, fall back to a standard non‑SRV URI.
    const attemptConnect = async (uri) => {
      try {
        return await mongoose.connect(uri, { serverSelectionTimeoutMS: 12000 });
      } catch (err) {
        // Detect SRV DNS failure (common error message)
        if (err.message && err.message.includes('querySrv')) {
          console.warn('⚠️ SRV DNS lookup failed, attempting non‑SRV connection');
          const nonSrvUri = uri.replace('+srv', '');
          return await mongoose.connect(nonSrvUri, { serverSelectionTimeoutMS: 12000 });
        }
        throw err;
      }
    };


    while (attempt < maxAttempts) {
      try {
        conn = await attemptConnect(mongoURI);
        break; // success
      } catch (err) {
        attempt++;
        console.warn(`⚠️ Connection attempt ${attempt} failed: ${err.message}`);
        if (attempt >= maxAttempts) {
          throw err; // rethrow after last attempt
        }
        await new Promise(r => setTimeout(r, 2000));
      }
    }

    // Verify correct database when testing
    if (isTest && conn.connection.name !== "dental_care_test") {
      console.error(
        `❌ Connected to wrong test database: ${conn.connection.name}. Expected dental_care_test.`
      );
      process.exit(1);
    }

    console.log(
      `✅ MongoDB Connected: ${conn.connection.host} [DB: ${conn.connection.name}]`
    );
  } catch (error) {
    console.error(`❌ MongoDB Connection Error: ${error.message}`);
    // Exit process with failure — server cannot run without DB
    process.exit(1);
  }
};

module.exports = connectDB;
