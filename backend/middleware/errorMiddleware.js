/**
 * middleware/errorMiddleware.js
 * ------------------------------
 * Global error handling middleware for Express.
 *
 * [Gujarati સમજણ]
 * આ file બે middleware functions define કરે છે:
 *
 * 1. notFound   → જ્યારે કોઈ route match ન થાય ત્યારે 404 error return કરે છે.
 * 2. errorHandler → app.js માં mount કરેલ global error handler.
 *    development mode માં full stack trace return કરે છે,
 *    production mode માં stack trace hide કરે છે (security).
 *
 * બધા errors consistent JSON format માં return થાય છે:
 * { success: false, message: "...", stack: "..." }
 */

// ─── 404 Not Found Handler ──────────────────────────────────────────────────
const notFound = (req, res, next) => {
  const error = new Error(`Route Not Found: ${req.method} ${req.originalUrl}`);
  res.status(404);
  next(error);
};

// ─── Global Error Handler ────────────────────────────────────────────────────
const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || err.status || (res.statusCode === 200 ? 500 : res.statusCode);
  let message = err.message || "Internal Server Error";

  if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON request payload.";
  } else if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${err.path || "resource"} identifier.`;
  } else if (err.name === "ValidationError") {
    statusCode = 400;
    const details = Object.values(err.errors || {}).map((item) => item.message).filter(Boolean);
    message = details.length ? details.join("; ") : "Validation failed.";
  } else if (err.name === "VersionError") {
    statusCode = 409;
    message = "Resource has changed since it was loaded. Refresh and retry.";
  } else if (err.code === 11000) {
    statusCode = 409;
    message = "Duplicate record conflicts with a unique database constraint.";
  }

  // Never leak connection URIs, Bearer tokens, or credentials in error messages
  message = String(message)
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[redacted MongoDB URI]")
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, "Bearer [redacted]")
    .replace(/(password|passwd|pwd)=([^&\s]+)/gi, "$1=[redacted]");

  if (statusCode >= 500 && process.env.NODE_ENV === "production") {
    message = "Internal Server Error";
  }

  res.status(statusCode).json({
    success: false,
    message,
    // Show stack trace only in development — never in production
    stack: process.env.NODE_ENV === "development" ? err.stack : undefined,
  });
};

module.exports = { notFound, errorHandler };
