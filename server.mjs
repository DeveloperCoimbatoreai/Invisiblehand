import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AI3DProviderManager, createMinimalGarmentGLB } from "./providers/ai3d.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8090);
const SECRET = process.env.ADMIN_SESSION_SECRET || "invisible-hand-dev-secret-change-in-prod";
const ADMIN_PASS = process.env.ADMIN_PASSWORD || "invisiblehand2026";

const DATA_DIR = path.join(__dirname, "data");
const STORAGE_MODELS = path.join(__dirname, "storage", "models");
const STORAGE_UPLOADS = path.join(__dirname, "storage", "uploads");
[DATA_DIR, STORAGE_MODELS, STORAGE_UPLOADS].forEach(d => fs.mkdirSync(d, { recursive: true }));

const DB_PATH = path.join(DATA_DIR, "db.json");
const aiManager = new AI3DProviderManager();

function loadDB() {
  if (!fs.existsSync(DB_PATH)) {
    const seed = {
      products: [
        { id: "ih-01", name: "Atelier Heavy Hoodie", category: "Hoodies", sku: "IH-HD-01", price: 2499, discountPrice: null, sizes: ["S","M","L","XL"], colors: ["Heather","Bone","Forest","Obsidian"], description: "480gsm loopback French terry with dropped shoulders.", status: "published", featured: true, newArrival: true, modelAssetId: null, createdAt: new Date().toISOString() },
        { id: "ih-02", name: "Core 240gsm Tee", category: "T-shirts", sku: "IH-TS-01", price: 999, discountPrice: null, sizes: ["S","M","L","XL"], colors: ["White","Ash","Charcoal","Navy"], description: "Combed organic cotton jersey with tailored drape.", status: "published", featured: false, newArrival: true, modelAssetId: null, createdAt: new Date().toISOString() },
        { id: "ih-03", name: "Charcoal Wool Trouser", category: "Bottoms", sku: "IH-BT-01", price: 2899, discountPrice: null, sizes: ["S","M","L","XL"], colors: ["Charcoal","Black","Slate"], description: "Tailored straight-leg trousers with crisp front crease.", status: "published", featured: false, newArrival: false, modelAssetId: null, createdAt: new Date().toISOString() },
        { id: "ih-04", name: "Everyday Knit Sweater", category: "Casual", sku: "IH-CS-01", price: 2199, discountPrice: null, sizes: ["S","M","L","XL"], colors: ["White","Oat","Sage","Black"], description: "Fine-gauge cotton knit for effortless layering.", status: "published", featured: false, newArrival: false, modelAssetId: null, createdAt: new Date().toISOString() },
        { id: "ih-05", name: "Pure Linen Shirt", category: "Shirts", sku: "IH-SH-01", price: 2299, discountPrice: null, sizes: ["S","M","L","XL"], colors: ["White","Sand","Sky","Olive"], description: "100% European flax linen with mother-of-pearl buttons.", status: "published", featured: false, newArrival: false, modelAssetId: null, createdAt: new Date().toISOString() },
        { id: "ih-06", name: "Atelier Linen Drape", category: "Designer Shirts", sku: "IH-DS-01", price: 3899, discountPrice: null, sizes: ["S","M","L","XL"], colors: ["Alabaster","Champagne","Obsidian"], description: "Runway-cut linen shirt with elongated cuffs.", status: "published", featured: true, newArrival: true, modelAssetId: null, createdAt: new Date().toISOString() }
      ],
      modelAssets: [],
      generationTasks: [],
      orders: [],
      auditLogs: []
    };
    fs.writeFileSync(DB_PATH, JSON.stringify(seed, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
}

function saveDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function logAction(db, actor, action, target) {
  db.auditLogs.unshift({ id: `log_${Date.now()}`, actor, action, target, at: new Date().toISOString() });
  if (db.auditLogs.length > 200) db.auditLogs.length = 200;
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (data.exp < Date.now()) return null;
  return data;
}

function isAdmin(req) {
  const auth = req.headers.authorization?.replace(/^Bearer\s+/i, "") || "";
  const cookieMatch = (req.headers.cookie || "").match(/ih_admin=([^;]+)/);
  const token = auth || (cookieMatch ? cookieMatch[1] : "");
  const session = verifyToken(token);
  return session && session.role === "admin" ? session : null;
}

function readBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", c => {
      size += c.length;
      if (size > maxBytes) { reject(new Error("Payload too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJSON(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function validateGLB(buf) {
  if (buf.length < 20) return { valid: false, reason: "File too small to be a valid GLB" };
  const magic = buf.readUInt32LE(0);
  if (magic !== 0x46546C67) return { valid: false, reason: "Invalid GLB magic header (expected glTF)" };
  const version = buf.readUInt32LE(4);
  if (version !== 2) return { valid: false, reason: `Unsupported glTF version: ${version}` };
  return { valid: true, version, byteLength: buf.length };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp"
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  try {
    // Public APIs
    if (pathname === "/api/products" && req.method === "GET") {
      const db = loadDB();
      const published = db.products.filter(p => p.status === "published").map(p => {
        const asset = db.modelAssets.find(m => m.id === p.modelAssetId && m.approvalStatus === "approved");
        return { ...p, approvedModel: asset || null };
      });
      return sendJSON(res, 200, { products: published });
    }

    if (pathname === "/api/orders" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const db = loadDB();
      const order = { ...body, id: `IH-${Math.floor(100000 + Math.random() * 900000)}`, createdAt: new Date().toISOString() };
      db.orders.unshift(order);
      saveDB(db);
      return sendJSON(res, 201, { order });
    }

    // Admin Auth
    if (pathname === "/api/admin/login" && req.method === "POST") {
      const { password } = JSON.parse((await readBody(req)).toString("utf8"));
      if (password !== ADMIN_PASS) return sendJSON(res, 401, { error: "Invalid admin credentials" });
      const token = signToken({ role: "admin", exp: Date.now() + 86400000 });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `ih_admin=${token}; HttpOnly; Path=/; SameSite=Lax`
      });
      return res.end(JSON.stringify({ token, role: "admin" }));
    }

    // Protected Admin APIs
    if (pathname.startsWith("/api/admin/")) {
      const admin = isAdmin(req);
      if (!admin) return sendJSON(res, 401, { error: "Unauthorized: Admin access required" });
      const db = loadDB();

      if (pathname === "/api/admin/dashboard" && req.method === "GET") {
        return sendJSON(res, 200, {
          metrics: {
            totalProducts: db.products.length,
            publishedProducts: db.products.filter(p => p.status === "published").length,
            draftProducts: db.products.filter(p => p.status === "draft").length,
            aiModels: db.modelAssets.filter(m => m.creationMethod === "ai").length,
            manualModels: db.modelAssets.filter(m => m.creationMethod === "manual").length,
            awaitingApproval: db.modelAssets.filter(m => m.approvalStatus === "awaiting_review").length,
            failedTasks: db.generationTasks.filter(t => t.status === "failed").length
          },
          providers: aiManager.getProviderStatus(),
          products: db.products,
          modelAssets: db.modelAssets,
          generationTasks: db.generationTasks,
          auditLogs: db.auditLogs.slice(0, 20)
        });
      }

      if (pathname === "/api/admin/products" && req.method === "POST") {
        const data = JSON.parse((await readBody(req)).toString("utf8"));
        const product = {
          id: `ih-${Date.now()}`,
          name: data.name,
          category: data.category,
          sku: data.sku || `IH-${Math.floor(1000 + Math.random() * 9000)}`,
          price: Number(data.price) || 1999,
          discountPrice: data.discountPrice ? Number(data.discountPrice) : null,
          sizes: data.sizes || ["S","M","L","XL"],
          colors: data.colors || ["Black","White"],
          description: data.description || "",
          status: "draft",
          featured: Boolean(data.featured),
          newArrival: Boolean(data.newArrival),
          modelAssetId: data.modelAssetId || null,
          createdAt: new Date().toISOString()
        };
        db.products.unshift(product);
        logAction(db, "admin", "CREATE_PRODUCT", product.id);
        saveDB(db);
        return sendJSON(res, 201, { product });
      }

      if (pathname.startsWith("/api/admin/products/") && req.method === "PATCH") {
        const id = pathname.split("/").pop();
        const idx = db.products.findIndex(p => p.id === id);
        if (idx === -1) return sendJSON(res, 404, { error: "Product not found" });
        const patch = JSON.parse((await readBody(req)).toString("utf8"));
        db.products[idx] = { ...db.products[idx], ...patch };
        logAction(db, "admin", "UPDATE_PRODUCT", id);
        saveDB(db);
        return sendJSON(res, 200, { product: db.products[idx] });
      }

      if (pathname.startsWith("/api/admin/products/") && req.method === "DELETE") {
        const id = pathname.split("/").pop();
        db.products = db.products.filter(p => p.id !== id);
        logAction(db, "admin", "DELETE_PRODUCT", id);
        saveDB(db);
        return sendJSON(res, 200, { deleted: id });
      }

      // Method A: AI Image-to-3D Generation Task
      if (pathname === "/api/admin/ai/generate" && req.method === "POST") {
        const data = JSON.parse((await readBody(req)).toString("utf8"));
        const taskId = `task_${Date.now()}`;
        const submission = await aiManager.submitTask({
          provider: data.provider || "meshy",
          frontImageUrl: data.frontImage || "",
          prompt: data.description || data.name
        });
        const task = {
          id: taskId,
          productId: data.productId || null,
          productName: data.name,
          category: data.category,
          provider: data.provider || "meshy",
          providerTaskId: submission.providerTaskId,
          mode: submission.mode,
          status: "processing",
          progress: 25,
          createdAt: new Date().toISOString()
        };
        db.generationTasks.unshift(task);
        logAction(db, "admin", "AI_GENERATE_SUBMIT", taskId);
        saveDB(db);

        // Simulate controlled async completion in mock-dev mode
        if (submission.mode === "mock-dev") {
          setTimeout(() => {
            const d2 = loadDB();
            const t = d2.generationTasks.find(x => x.id === taskId);
            if (!t) return;
            const glbBuf = createMinimalGarmentGLB();
            const fileName = `${taskId}.glb`;
            fs.writeFileSync(path.join(STORAGE_MODELS, fileName), glbBuf);
            const assetId = `asset_${Date.now()}`;
            d2.modelAssets.unshift({
              id: assetId,
              productId: t.productId,
              creationMethod: "ai",
              providerName: `${t.provider} (mock-dev)`,
              processedGlbUrl: `/storage/models/${fileName}`,
              fileSize: glbBuf.length,
              processingStatus: "completed",
              approvalStatus: "awaiting_review",
              config: { scale: 1, lighting: "studio", roughness: 0.6 },
              createdAt: new Date().toISOString()
            });
            t.status = "awaiting_review";
            t.progress = 100;
            t.modelAssetId = assetId;
            if (t.productId) {
              const prod = d2.products.find(p => p.id === t.productId);
              if (prod) prod.modelAssetId = assetId;
            }
            saveDB(d2);
          }, 2200);
        }
        return sendJSON(res, 202, { task });
      }

      // Method B: Manual GLB Upload (base64 payload)
      if (pathname === "/api/admin/models/upload" && req.method === "POST") {
        const data = JSON.parse((await readBody(req)).toString("utf8"));
        const buf = Buffer.from(data.fileBase64 || "", "base64");
        const check = validateGLB(buf);
        if (!check.valid) return sendJSON(res, 400, { error: check.reason });

        const assetId = `asset_${Date.now()}`;
        const fileName = `${assetId}.glb`;
        fs.writeFileSync(path.join(STORAGE_MODELS, fileName), buf);
        const asset = {
          id: assetId,
          productId: data.productId || null,
          creationMethod: "manual",
          providerName: "manual-upload",
          processedGlbUrl: `/storage/models/${fileName}`,
          fileSize: buf.length,
          processingStatus: "completed",
          approvalStatus: "awaiting_review",
          config: data.config || { scale: 1, lighting: "studio", roughness: 0.5 },
          createdAt: new Date().toISOString()
        };
        db.modelAssets.unshift(asset);
        if (data.productId) {
          const prod = db.products.find(p => p.id === data.productId);
          if (prod) prod.modelAssetId = assetId;
        }
        logAction(db, "admin", "MANUAL_GLB_UPLOAD", assetId);
        saveDB(db);
        return sendJSON(res, 201, { asset });
      }

      if (pathname.startsWith("/api/admin/models/") && pathname.endsWith("/review") && req.method === "POST") {
        const id = pathname.split("/")[4];
        const asset = db.modelAssets.find(m => m.id === id);
        if (!asset) return sendJSON(res, 404, { error: "Model asset not found" });
        const { decision } = JSON.parse((await readBody(req)).toString("utf8"));
        asset.approvalStatus = decision === "approve" ? "approved" : "rejected";
        logAction(db, "admin", `MODEL_${decision.toUpperCase()}`, id);
        saveDB(db);
        return sendJSON(res, 200, { asset });
      }
    }

    // Static file serving (with path traversal guard)
    let filePath = pathname === "/" ? "/index.html" : pathname === "/admin" ? "/admin.html" : pathname;
    const resolved = path.resolve(__dirname, "." + filePath);
    if (!resolved.startsWith(__dirname)) {
      res.writeHead(403); return res.end("Forbidden");
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      return fs.createReadStream(resolved).pipe(res);
    }

    res.writeHead(404);
    res.end("Not Found");
  } catch (err) {
    sendJSON(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`INVISIBLE HAND Studio running at http://localhost:${PORT}`);
  console.log(`Admin Studio available at http://localhost:${PORT}/admin`);
});
