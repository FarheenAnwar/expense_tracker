// Expense Tracker web server for CSC418 Assignment 4.
// Stores expenses in a MySQL database server. Every page shows the name of the
// pod that served it, so load balancing across replicas is visible.
// /api/stress holds memory for a while; it is used only to demonstrate the
// Horizontal Pod Autoscaler scaling on memory.

const express = require("express");
const mysql = require("mysql2/promise");
const os = require("os");

const PORT = Number(process.env.PORT || 3000);
const POD = os.hostname();
const STUDENT = process.env.STUDENT || "Student";
const APP_VERSION = process.env.APP_VERSION || "1.0";
const MAX_HOLD_MB = Number(process.env.MAX_HOLD_MB || 200);
const CATEGORIES = ["Food", "Transport", "Books", "Bills", "Other"];

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "expense",
  password: process.env.DB_PASSWORD || "expense123",
  database: process.env.DB_NAME || "expensedb",
  connectionLimit: 5,
  connectTimeout: 5000,
  allowPublicKeyRetrieval: true, // MySQL 8 sends its public key for the password login
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wait for MySQL (it can take a while to start) and create the table.
async function initDb(retries = 40) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS expenses (
           id INT AUTO_INCREMENT PRIMARY KEY,
           description VARCHAR(120) NOT NULL,
           amount DECIMAL(10,2) NOT NULL,
           category VARCHAR(20) NOT NULL,
           created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`
      );
      console.log("Database is ready");
      return;
    } catch (err) {
      console.log(`Database not ready (attempt ${i}/${retries}): ${err.code || err.message}`);
      await sleep(3000);
    }
  }
  throw new Error("Could not connect to the database");
}

function validate(body) {
  const description = String(body.description || "").trim();
  const amount = Number(body.amount);
  const category = String(body.category || "");
  if (!description) return { error: "Description is required" };
  if (description.length > 120) return { error: "Description must be at most 120 characters" };
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e7) return { error: "Amount must be a positive number" };
  if (!CATEGORIES.includes(category)) return { error: "Choose a valid category" };
  return { description, amount: Math.round(amount * 100) / 100, category };
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "Rs " + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function page({ rows, byCategory, total, error }) {
  const options = CATEGORIES.map((c) => `<option>${c}</option>`).join("");
  const items = rows
    .map(
      (r) => `<tr><td>${esc(r.description)}</td><td>${esc(r.category)}</td><td class="num">${money(r.amount)}</td>
      <td><form method="post" action="/delete/${r.id}"><button>Delete</button></form></td></tr>`
    )
    .join("");
  const cats = byCategory.map((c) => `<li>${esc(c.category)}: <b>${money(c.sum)}</b></li>`).join("");
  return `<!DOCTYPE html><html><head><title>Expense Tracker - Kubernetes</title>
<style>
 body{font-family:Segoe UI,Arial,sans-serif;max-width:760px;margin:30px auto;color:#1f2933;background:#f7f9fb}
 h1{color:#0b6e4f;margin-bottom:6px}
 .pod{background:#e3f5ee;border-left:4px solid #0b6e4f;padding:8px 12px}
 form.add{display:flex;gap:8px;margin:18px 0} form.add input,form.add select{padding:8px}
 form.add input[name=description]{flex:1} button{padding:6px 12px;cursor:pointer}
 table{width:100%;border-collapse:collapse;background:#fff} td,th{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left}
 .num{text-align:right} .error{background:#fdecea;color:#a12622;padding:10px}
 .summary{display:flex;justify-content:space-between;align-items:flex-start;margin:12px 0}
 footer{margin-top:28px;color:#6b7280;font-size:13px}
</style></head><body>
<h1>Expense Tracker</h1>
<p class="pod">Served by pod: <b id="pod-name">${esc(POD)}</b></p>
${error ? `<p class="error">${esc(error)}</p>` : ""}
<form class="add" method="post" action="/add">
 <input name="description" placeholder="What did you spend on?" maxlength="120" required>
 <input name="amount" type="number" step="0.01" min="0.01" placeholder="Amount (Rs)" required>
 <select name="category">${options}</select>
 <button type="submit">Add</button>
</form>
<div class="summary"><div>Total spent: <b id="total">${money(total)}</b><br><small>${rows.length} expenses stored in MySQL</small></div>
<ul>${cats}</ul></div>
<table><tr><th>Description</th><th>Category</th><th class="num">Amount</th><th></th></tr>${items}</table>
<footer>Version ${esc(APP_VERSION)} &middot; ${esc(STUDENT)}</footer>
</body></html>`;
}

const app = express();
app.use(express.urlencoded({ extended: false }));

app.get("/", async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id, description, amount, category FROM expenses ORDER BY id DESC");
    const [byCategory] = await pool.query(
      "SELECT category, SUM(amount) AS sum FROM expenses GROUP BY category ORDER BY sum DESC"
    );
    const total = rows.reduce((s, r) => s + Number(r.amount), 0);
    res.send(page({ rows, byCategory, total, error: req.query.error }));
  } catch (err) {
    res.status(503).send(page({ rows: [], byCategory: [], total: 0, error: "Database server is not reachable" }));
  }
});

app.post("/add", async (req, res) => {
  const v = validate(req.body);
  if (v.error) return res.redirect("/?error=" + encodeURIComponent(v.error));
  try {
    await pool.query("INSERT INTO expenses (description, amount, category) VALUES (?, ?, ?)", [
      v.description, v.amount, v.category,
    ]);
    res.redirect("/");
  } catch (err) {
    res.redirect("/?error=" + encodeURIComponent("Database server is not reachable"));
  }
});

app.post("/delete/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM expenses WHERE id = ?", [Number(req.params.id)]);
    res.redirect("/");
  } catch (err) {
    res.redirect("/?error=" + encodeURIComponent("Database server is not reachable"));
  }
});

// ---- memory stress for the HPA demonstration ----
let heldMb = 0;
app.get("/api/stress", (req, res) => {
  const mb = Math.max(1, Math.min(Number(req.query.mb) || 25, 100));
  const seconds = Math.max(1, Math.min(Number(req.query.seconds) || 90, 600));
  if (heldMb + mb > MAX_HOLD_MB) return res.status(429).json({ pod: POD, heldMb, accepted: false });
  heldMb += mb;
  let block = Buffer.alloc(mb * 1024 * 1024, 1); // filled, so the memory is really used
  setTimeout(() => {
    block = null;
    heldMb -= mb;
    if (global.gc) global.gc(); // free the buffer now, so the pod's memory falls again
  }, seconds * 1000);
  res.json({ pod: POD, heldMb, accepted: true });
});

app.get("/healthz", async (req, res) => {
  let database = "connected";
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    database = "unreachable";
  }
  res.json({ status: "ok", pod: POD, database, heldMb });
});

initDb()
  .then(() => app.listen(PORT, () => console.log(`Expense Tracker listening on ${PORT} (pod ${POD})`)))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
