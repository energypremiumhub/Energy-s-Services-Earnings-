
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const BOT_USERNAME = (process.env.BOT_USERNAME || "EnergysServicesBot").replace("@", "");
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!BOT_TOKEN || !SESSION_SECRET) {
  console.error("Missing BOT_TOKEN or SESSION_SECRET");
  process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

app.use(express.json({ limit: "1mb" }));

// Serve website files
app.use(express.static(__dirname));

const DB_PATH = path.join(__dirname, "data.json");

let db = {
  users: {},
  pending: {},
  connections: []
};

try {
  if (fs.existsSync(DB_PATH)) {
    db = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
  }
} catch (e) {
  console.error("Database error:", e.message);
}

function saveDB() {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET)
    .update(value)
    .digest("hex");
}

function createSession(user) {
  const payload = Buffer.from(JSON.stringify(user)).toString("base64url");
  return payload + "." + sign(payload);
}

function getSession(req) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [payload, signature] = parts;
  const expected = sign(payload);

  const a = Buffer.from(signature);
  const b = Buffer.from(expected);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString());
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const user = getSession(req);

  if (!user) {
    return res.status(401).json({
      success: false,
      message: "Telegram login required"
    });
  }

  req.user = user;
  next();
}

function verifyTelegramLogin(data) {
  if (!data || !data.hash || !data.id || !data.auth_date) return false;

  if (Math.abs(Date.now() / 1000 - Number(data.auth_date)) > 86400) {
    return false;
  }

  const checkString = Object.keys(data)
    .filter(key => key !== "hash")
    .sort()
    .map(key => `${key}=${data[key]}`)
    .join("\n");

  const secretKey = crypto.createHash("sha256")
    .update(BOT_TOKEN)
    .digest();

  const calculated = crypto.createHmac("sha256", secretKey)
    .update(checkString)
    .digest("hex");

  const a = Buffer.from(data.hash, "hex");
  const b = Buffer.from(calculated, "hex");

  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Main website route
app.get("/", (req, res) => {
  const file = path.join(__dirname, "index.html");

  if (!fs.existsSync(file)) {
    return res.status(404).send(
      "index.html not found. Place index.html beside server.js."
    );
  }

  res.sendFile(file);
});

// Health
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB Backend",
    bot: "running"
  });
});

// Configuration
app.get("/api/config", (req, res) => {
  res.json({ botUsername: BOT_USERNAME });
});

// Telegram login
app.post("/api/auth/telegram", (req, res) => {
  const data = req.body;

  if (!verifyTelegramLogin(data)) {
    return res.status(401).json({
      success: false,
      message: "Telegram authentication failed"
    });
  }

  const user = {
    id: String(data.id),
    first_name: data.first_name || "",
    last_name: data.last_name || "",
    username: data.username || "",
    photo_url: data.photo_url || ""
  };

  db.users[user.id] = user;
  saveDB();

  res.json({
    success: true,
    user,
    session: createSession(user)
  });
});

// Current user
app.get("/api/me", auth, (req, res) => {
  res.json({ success: true, user: req.user });
});

// Generate connection code
app.post("/api/connections/code", auth, (req, res) => {
  const type = req.body.type;

  if (!["channel", "group"].includes(type)) {
    return res.status(400).json({
      success: false,
      message: "Invalid type"
    });
  }

  const code = crypto.randomBytes(4).toString("hex").toUpperCase();

  db.pending[code] = {
    ownerId: String(req.user.id),
    type,
    createdAt: Date.now()
  };

  saveDB();

  res.json({
    success: true,
    code,
    command: `/connect ${code}`,
    botUsername: BOT_USERNAME
  });
});

// List connections
app.get("/api/connections", auth, (req, res) => {
  res.json({
    success: true,
    connections: db.connections.filter(
      item => item.ownerId === String(req.user.id)
    )
  });
});

// Connect Telegram chat
async function connectChat(chat, code, senderId = null) {
  const pending = db.pending[code];

  if (!pending) return "Invalid connection code.";

  if (Date.now() - pending.createdAt > 15 * 60 * 1000) {
    delete db.pending[code];
    saveDB();
    return "Connection code expired.";
  }

  if (senderId && String(senderId) !== pending.ownerId) {
    return "Only the account that generated this code can connect.";
  }

  const type = chat.type === "channel" ? "channel" : "group";

  if (type !== pending.type) {
    return "Wrong channel/group type.";
  }

  try {
    const owner = await bot.getChatMember(chat.id, pending.ownerId);
    const botMember = await bot.getChatMember(chat.id, bot.botInfo.id);

    if (!["creator", "administrator"].includes(owner.status)) {
      return "You must be an administrator of this chat.";
    }

    if (!["creator", "administrator"].includes(botMember.status)) {
      return "Please add EARN HUB Bot as administrator.";
    }

    const connection = {
      id: String(chat.id),
      ownerId: pending.ownerId,
      title: chat.title || "Telegram Chat",
      type,
      username: chat.username || "",
      status: "Active",
      connectedAt: new Date().toISOString()
    };

    const index = db.connections.findIndex(
      item => item.id === connection.id
    );

    if (index >= 0) db.connections[index] = connection;
    else db.connections.push(connection);

    delete db.pending[code];
    saveDB();

    return "✅ EARN HUB connected successfully!";

  } catch (error) {
    console.error(error.message);
    return "Unable to verify chat. Check bot permissions.";
  }
}

// Group connection
bot.on("message", async message => {
  if (!message.text || !message.chat) return;

  const match = message.text.trim().match(
    /^\/connect(?:@\w+)?\s+([A-F0-9]{8})$/i
  );

  if (!match) return;

  const result = await connectChat(
    message.chat,
    match[1].toUpperCase(),
    message.from?.id
  );

  bot.sendMessage(message.chat.id, result);
});

// Channel connection
bot.on("channel_post", async message => {
  if (!message.text || !message.chat) return;

  const match = message.text.trim().match(
    /^\/connect(?:@\w+)?\s+([A-F0-9]{8})$/i
  );

  if (!match) return;

  const result = await connectChat(
    message.chat,
    match[1].toUpperCase()
  );

  bot.sendMessage(message.chat.id, result);
});

// Advertising status
app.get("/api/ads/status", auth, (req, res) => {
  res.json({
    success: true,
    enabled: false,
    message: "Advertising system is not activated yet."
  });
});

// 404
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found"
  });
});

bot.on("polling_error", error => {
  console.error("Telegram polling error:", error.message);
});

bot.getMe()
  .then(info => {
    bot.botInfo = info;
    console.log("Bot connected:", info.username);
  })
  .catch(error => console.error(error.message));

app.listen(PORT, () => {
  console.log("EARN HUB running on port " + PORT);
});
