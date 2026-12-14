/**
 * app.js
 * -------
 * Express application configuration.
 * This file sets up ALL middleware and routes.
 * server.js imports this and starts the HTTP server.
 *
 * [Gujarati સમજણ]
 * app.js Express application ને configure કરે છે.
 * અહીં:
 *  - Security headers (helmet) set થાય છે
 *  - CORS configure થાય છે (React frontend ને allow કરવા)
 *  - JSON request body parse થાય છે
 *  - Rate limiting apply થાય છે (DDoS protection)
 *  - Cookie parser configure થાય છે
 *  - API routes mount થાય છે
 *  - 404 અને global error handler mount થાય છે
 *
 * server.js આ file import કરીને HTTP server start કરે છે.
 */

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");

// ─── Route Imports ────────────────────────────────────────────────────────────
const healthRoute            = require("./routes/healthRoute");
const authRoute              = require("./routes/authRoute");
const patientRoute           = require("./routes/patientRoute");
const dentistRoute           = require("./routes/dentistRoute");
const appointmentRoute       = require("./routes/appointmentRoute");
const dentalServiceRoute     = require("./routes/dentalServiceRoute");
const serviceCategoryRoute   = require("./routes/serviceCategoryRoute");
const treatmentRoutes        = require("./routes/treatmentRoutes");
const dentalChartRoutes      = require("./routes/dentalChartRoutes");
const treatmentSessionRoutes = require("./routes/treatmentSessionRoutes");
const medicineCategoryRoutes = require("./routes/medicineCategoryRoutes");
const medicineRoutes         = require("./routes/medicineRoutes");
const prescriptionRoutes     = require("./routes/prescriptionRoutes");

// ─── Middleware Imports ───────────────────────────────────────────────────────
const { notFound, errorHandler } = require("./middleware/errorMiddleware");

// ─── Initialize Express App ───────────────────────────────────────────────────
const app = express();

function resolveTrustProxy(rawValue) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return false;
  }
  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === "false" || normalized === "0") return false;
  if (["loopback", "linklocal", "uniquelocal"].includes(normalized)) return normalized;
  if (/^\d+$/.test(normalized)) {
    const hops = Number(normalized);
    if (hops >= 1 && hops <= 5) return hops;
  }
  throw new Error("Invalid TRUST_PROXY configuration: expected false, loopback/linklocal/uniquelocal, or integer hops 1-5.");
}

app.set("trust proxy", resolveTrustProxy(process.env.TRUST_PROXY));

// ─── Security Middleware ──────────────────────────────────────────────────────
// helmet: HTTP response headers ને secure બનાવે છે (XSS, clickjacking, etc.)
app.use(helmet());

// ─── CORS Configuration ───────────────────────────────────────────────────────
// CLIENT_URL = React frontend origin (default: http://localhost:5173)
const corsOptions = {
  origin: process.env.CLIENT_URL || "http://localhost:5173",
  credentials: true, // Allow cookies / Authorization headers
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
};
app.use(cors(corsOptions));

// ─── Body Parsers ─────────────────────────────────────────────────────────────
// JSON body parse કરવા (e.g. POST /api/auth/login)
app.use(express.json({ limit: "10mb" }));
// URL-encoded form data parse કરવા
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// ─── Request Sanitization (NoSQL Injection / Prototype / Depth Guard) ────────
function inspectPayloadSafety(value, depth = 0) {
  if (depth > 20) return "Excessive request nesting depth.";
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = inspectPayloadSafety(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key.includes("\0") || key === "__proto__" || key === "constructor" || key === "prototype") {
      return "Prohibited operator or prototype key detected.";
    }
    const err = inspectPayloadSafety(value[key], depth + 1);
    if (err) return err;
  }
  return null;
}

app.use((req, res, next) => {
  const errReason =
    inspectPayloadSafety(req.body) ||
    inspectPayloadSafety(req.query) ||
    inspectPayloadSafety(req.params);
  if (errReason) {
    return res.status(400).json({
      success: false,
      message: `Invalid request payload: ${errReason}`,
    });
  }
  next();
});

// ─── Cookie Parser ────────────────────────────────────────────────────────────
// Cookie-based JWT tokens read કરવા (future auth module)
app.use(cookieParser());

// ─── Rate Limiters ────────────────────────────────────────────────────────────
// Global API limiter (15-min window) and stricter authentication brute-force limiter
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === "test" ? 5000 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again after 15 minutes.",
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === "test" ? 5000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many authentication attempts. Please try again after 15 minutes.",
  },
});

app.use("/api", apiLimiter);
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

// ─── API Routes ───────────────────────────────────────────────────────────────
// Health check: GET /api/health
app.use("/api/health", healthRoute);

// Phase 2: Authentication & User Account
app.use("/api/auth", authRoute);

// Phase 3: Patient Management
app.use("/api/patients", patientRoute);

// Phase 4: Dentist Management
app.use("/api/dentists", dentistRoute);

// Phase 5: Appointment Management
app.use("/api/appointments", appointmentRoute);

// Phase 6: Dental Services Management
app.use("/api/dental-services", dentalServiceRoute);
app.use("/api/service-categories", serviceCategoryRoute);

// Phase 7: Treatment Management, Dental Charts & Treatment Sessions
app.use("/api/treatments", treatmentRoutes);
app.use("/api/dental-charts", dentalChartRoutes);
app.use("/api/treatment-sessions", treatmentSessionRoutes);

// Phase 8: Prescription & Medicine Catalogue Management
app.use("/api/medicine-categories", medicineCategoryRoutes);
app.use("/api/medicines", medicineRoutes);
app.use("/api/prescriptions", prescriptionRoutes);

// ─── Root Endpoint ────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to Dental Care API",
    version: "1.0.0",
    docs: "Use /api/health to check server status",
  });
});

// ─── Error Handling Middleware (Must be LAST) ─────────────────────────────────
// 404 handler: matched route ન મળ્યો
app.use(notFound);
// Global error handler
app.use(errorHandler);

module.exports = app;
