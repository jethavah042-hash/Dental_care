// dns.js – early DNS override for MongoDB Atlas SRV resolution
// This file must be required **before** any module that imports `mongoose`.
// It forces Node's DNS resolver to use public DNS servers that support SRV/TXT records.
// The list below mirrors widely‑used public resolvers.
const dns = require('dns');
// Set public DNS servers (Google and Cloudflare)
dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);

module.exports = dns;
