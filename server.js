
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
  console.error("BOT_TOKEN or SESSION_SECRET is missing!");
  process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

app.use(express.json());
app.use(express.static(__dirname));

const DATA_FILE = path.join(__dirname, "data.json");

let db = {
  users: {},
  pending: {},
  connections: []
};

if (fs.existsSync(DATA_FILE)) {
  try {
    db = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch (error) {
    console.error("Database loading error:", error);
  }
}

function saveDB() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

function sign(value) {
  return crypto
    .createHmac("sha256", SESSION_SECRET)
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
    return JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const user = getSession(req);

  if (!user) {
    return res.status(401).json({
      success: false,
      message: "Please login with Telegram."
    });
  }

  req.user = user;
  next();
}

function verifyTelegramLogin(data) {
  const receivedHash = data.hash;

  if (!receivedHash || !data.id || !data.auth_date) {
    return false;
  }

  const authDate = Number(data.auth_date);

  if (
    !Number.isFinite(authDate) ||
    Math.abs(Date.now() / 1000 - authDate) > 86400
  ) {
    return false;
  }

  const checkData = Object.keys(data)
    .filter(key => key !== "hash" && data[key] !== undefined)
    .sort()
    .map(key => `${key}=${data[key]}`)
    .join("\n");

  const secretKey = crypto
    .createHash("sha256")
    .update(BOT_TOKEN)
    .digest();

  const calculatedHash = crypto
    .createHmac("sha256", secretKey)
    .update(checkData)
    .digest("hex");

  const a = Buffer.from(receivedHash, "hex");
  const b = Buffer.from(calculatedHash, "hex");

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

// Website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    status: "EARN HUB Backend is running",
    bot: BOT_USERNAME
  });
});

// Website configuration
app.get("/api/config", (req, res) => {
  res.json({
    botUsername: BOT_USERNAME
  });
});

// Telegram Login
app.post("/api/auth/telegram", (req, res) => {
  const data = req.body;

  if (!verifyTelegramLogin(data)) {
    return res.status(401).json({
      success: false,
      message: "Telegram authentication failed."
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

  const session = createSession(user);

  res.json({
    success: true,
    user,
    session
  });
});

// Current user
app.get("/api/me", auth, (req, res) => {
  res.json({
    success: true,
    user: req.user
  });
});

// Generate channel/group connection code
app.post("/api/connections/code", auth, (req, res) => {
  const type = req.body.type;

  if (!["channel", "group"].includes(type)) {
    return res.status(400).json({
      success: false,
      message: "Invalid connection type."
    });
  }

  const code = crypto.randomBytes(4)
    .toString("hex")
    .toUpperCase();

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

// Connected channels and groups
app.get("/api/connections", auth, (req, res) => {
  const connections = db.connections.filter(
    item => item.ownerId === String(req.user.id)
  );

  res.json({
    success: true,
    connections
  });
});

// Verify and save Telegram chat
async function connectChat(chat, code, senderId = null) {
  const pending = db.pending[code];

  if (!pending) {
    return {
      success: false,
      message: "Invalid or expired connection code."
    };
  }

  if (Date.now() - pending.createdAt > 15 * 60 * 1000) {
    delete db.pending[code];
    saveDB();

    return {
      success: false,
      message: "Connection code expired."
    };
  }

  if (senderId && String(senderId) !== pending.ownerId) {
    return {
      success: false,
      message: "Only the account that generated this code can connect."
    };
  }

  const actualType = chat.type === "channel" ? "channel" : "group";

  if (pending.type !== actualType) {
    return {
      success: false,
      message: "Wrong chat type for this connection code."
    };
  }

  try {
    const owner = await bot.getChatMember(chat.id, pending.ownerId);
    const botMember = await bot.getChatMember(chat.id, bot.botInfo.id);

    if (!["creator", "administrator"].includes(owner.status)) {
      return {
        success: false,
        message: "You must be a channel/group administrator."
      };
    }

    if (!["administrator", "creator"].includes(botMember.status)) {
      return {
        success: false,
        message: "Please add EARN HUB Bot as an administrator first."
      };
    }

    const connection = {
      id: String(chat.id),
      ownerId: pending.ownerId,
      title: chat.title || "Telegram Chat",
      type: actualType,
      username: chat.username || "",
      connectedAt: new Date().toISOString(),
      status: "Active"
    };

    const existingIndex = db.connections.findIndex(
      item => item.id === connection.id
    );

    if (existingIndex >= 0) {
      db.connections[existingIndex] = connection;
    } else {
      db.connections.push(connection);
    }

    delete db.pending[code];
    saveDB();

    return {
      success: true,
      message: "EARN HUB connection successful!"
    };

  } catch (error) {
    console.error("Chat verification error:", error.message);

    return {
      success: false,
      message: "Could not verify chat. Check bot admin permissions."
    };
  }
}

// Group connection command
bot.on("message", async message => {
  if (!message.text || !message.chat) return;

  const match = message.text.trim().match(/^\/connect(?:@\w+)?\s+([A-F0-9]{8})$/i);

  if (!match) return;

  const code = match[1].toUpperCase();

  const result = await connectChat(
    message.chat,
    code,
    message.from?.id
  );

  bot.sendMessage(message.chat.id, result.message);
});

// Channel connection command
bot.on("channel_post", async message => {
  if (!message.text || !message.chat) return;

  const match = message.text.trim().match(/^\/connect(?:@\w+)?\s+([A-F0-9]{8})$/i);

  if (!match) return;

  const code = match[1].toUpperCase();

  const result = await connectChat(message.chat, code);

  bot.sendMessage(message.chat.id, result.message);
});

// Ads status - not activated yet
app.get("/api/ads/status", auth, (req, res) => {
  res.json({
    success: true,
    enabled: false,
    message: "Advertising campaigns are not activated yet."
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err);

  res.status(500).json({
    success: false,
    message: "Internal server error."
  });
});

bot.on("polling_error", error => {
  console.error("Telegram polling error:", error.message);
});

bot.getMe()
  .then(info => {
    bot.botInfo = info;
    console.log("Telegram Bot connected:", info.username);
  })
  .catch(error => {
    console.error("Bot connection failed:", error.message);
  });

app.listen(PORT, () => {
  console.log(`EARN HUB Backend running on port ${PORT}`);
});
