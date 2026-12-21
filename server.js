
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const BOT_USERNAME = process.env.BOT_USERNAME || "EnergysServicesBot";
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!BOT_TOKEN) {
  console.error("BOT_TOKEN is missing!");
  process.exit(1);
}

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error("SESSION_SECRET must be at least 32 characters.");
  process.exit(1);
}

const DB_FILE = path.join(__dirname, "data.json");

function loadDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch {
    return {
      users: {},
      channels: [],
      groups: [],
      pending: {}
    };
  }
}

let db = loadDB();

function saveDB() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));

  return x.length === y.length &&
    crypto.timingSafeEqual(x, y);
}

function sign(payload) {
  return crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(payload)
    .digest("hex");
}

function createSession(user) {
  const payload = Buffer.from(JSON.stringify({
    id: String(user.id),
    first_name: user.first_name || "",
    username: user.username || "",
    exp: Date.now() + 7 * 86400000
  })).toString("base64url");

  return payload + "." + sign(payload);
}

function getUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  if (!safeEqual(sign(parts[0]), parts[1])) {
    return null;
  }

  try {
    const user = JSON.parse(
      Buffer.from(parts[0], "base64url").toString()
    );

    if (user.exp < Date.now()) return null;
    return user;
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const user = getUser(req);

  if (!user) {
    return res.status(401).json({
      error: "Please login with Telegram."
    });
  }

  req.user = user;
  next();
}

function verifyTelegramLogin(data) {
  if (!data || !data.hash || !data.id || !data.auth_date) {
    return false;
  }

  const age = Date.now() / 1000 - Number(data.auth_date);

  if (age < -60 || age > 86400) return false;

  const checkString = Object.keys(data)
    .filter(key => key !== "hash")
    .sort()
    .map(key => `${key}=${data[key]}`)
    .join("\n");

  const secret = crypto
    .createHash("sha256")
    .update(BOT_TOKEN)
    .digest();

  const expected = crypto
    .createHmac("sha256", secret)
    .update(checkString)
    .digest("hex");

  return safeEqual(expected, data.hash);
}

const bot = new TelegramBot(BOT_TOKEN, {
  polling: {
    autoStart: true,
    params: {
      timeout: 10,
      allowed_updates: [
        "message",
        "channel_post",
        "my_chat_member"
      ]
    }
  }
});

bot.on("polling_error", error => {
  console.error("Telegram polling error:", error.message);
});

function generateCode() {
  return crypto.randomBytes(4).toString("hex").toUpperCase();
}

function isAdmin(member) {
  return member &&
    ["creator", "administrator"].includes(member.status);
}

async function verifyConnection(chat, code) {
  const pending = db.pending[code];

  if (!pending) {
    return "❌ Code မမှန်ပါ။ Website မှ Code အသစ်ယူပါ။";
  }

  if (pending.expiresAt < Date.now()) {
    delete db.pending[code];
    saveDB();

    return "❌ Code သက်တမ်းကုန်သွားပါပြီ။";
  }

  const expectedType = pending.type;

  if (
    expectedType === "channel" &&
    chat.type !== "channel"
  ) {
    return "❌ ဒီ Code က Channel အတွက်ပါ။";
  }

  if (
    expectedType === "group" &&
    !["group", "supergroup"].includes(chat.type)
  ) {
    return "❌ ဒီ Code က Group အတွက်ပါ။";
  }

  try {
    const owner = await bot.getChatMember(
      chat.id,
      pending.userId
    );

    if (!isAdmin(owner)) {
      return "❌ သင့် Account က ဒီ Channel/Group ရဲ့ Admin မဟုတ်ပါ။";
    }

    const me = await bot.getMe();

    const botMember = await bot.getChatMember(
      chat.id,
      me.id
    );

    if (!isAdmin(botMember)) {
      return "❌ EARN HUB Bot ကို Admin ပေးပါ။";
    }

    const list = expectedType === "channel"
      ? db.channels
      : db.groups;

    const exists = list.some(item =>
      String(item.chatId) === String(chat.id) &&
      String(item.ownerId) === String(pending.userId)
    );

    if (!exists) {
      list.push({
        id: crypto.randomUUID(),
        ownerId: String(pending.userId),
        chatId: String(chat.id),
        title: chat.title || "Telegram Chat",
        username: chat.username || "",
        type: chat.type,
        status: "active",
        verifiedAt: new Date().toISOString()
      });
    }

    delete db.pending[code];
    saveDB();

    return "✅ " + (chat.title || "Channel") +
      " ကို EARN HUB နဲ့ ချိတ်ဆက်ပြီးပါပြီ။";

  } catch (error) {
    console.error("Verify error:", error.message);

    return "❌ Verify မအောင်မြင်ပါ။ Bot Admin Permission ကို ပြန်စစ်ပါ။";
  }
}

async function handleConnect(chat, text) {
  const match = text.match(
    /^\/connect(?:@\w+)?\s+([A-F0-9]{8})$/i
  );

  if (!match) return;

  const code = match[1].toUpperCase();

  const result = await verifyConnection(chat, code);

  try {
    await bot.sendMessage(chat.id, result);
  } catch (error) {
    console.error("Reply error:", error.message);
  }
}

bot.onText(/^\/start(?:@\w+)?(?:\s+(.+))?$/, async (msg, match) => {
  const payload = (match[1] || "").trim();

  if (payload === "connect_channel") {
    return bot.sendMessage(
      msg.chat.id,
      "Channel ချိတ်ရန် Website ထဲဝင်ပြီး Connect Channel ကိုနှိပ်ပါ။"
    );
  }

  if (payload === "connect_group") {
    return bot.sendMessage(
      msg.chat.id,
      "Group ချိတ်ရန် Website ထဲဝင်ပြီး Connect Group ကိုနှိပ်ပါ။"
    );
  }

  bot.sendMessage(
    msg.chat.id,
    "👋 Welcome to EARN HUB!\n\n" +
    "Channel ချိတ်ရန်:\n/start connect_channel\n\n" +
    "Group ချိတ်ရန်:\n/start connect_group"
  );
});

bot.on("channel_post", msg => {
  handleConnect(msg, msg.text || "");
});

bot.on("message", msg => {
  if (
    msg.chat &&
    ["group", "supergroup"].includes(msg.chat.type) &&
    msg.text
  ) {
    handleConnect(msg.chat, msg.text);
  }
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB Backend"
  });
});

app.get("/api/config", (req, res) => {
  res.json({ botUsername: BOT_USERNAME });
});

app.post("/api/auth/telegram", (req, res) => {
  const data = req.body;

  if (!verifyTelegramLogin(data)) {
    return res.status(401).json({
      error: "Telegram Login verification failed."
    });
  }

  const user = {
    id: String(data.id),
    first_name: data.first_name || "",
    username: data.username || "",
    photo_url: data.photo_url || ""
  };

  db.users[user.id] = user;
  saveDB();

  res.json({
    token: createSession(user),
    user
  });
});

app.post("/api/connections/code", auth, (req, res) => {
  const type = req.body.type;

  if (!["channel", "group"].includes(type)) {
    return res.status(400).json({
      error: "Invalid connection type."
    });
  }

  const code = generateCode();

  db.pending[code] = {
    userId: String(req.user.id),
    type,
    expiresAt: Date.now() + 10 * 60 * 1000
  };

  saveDB();

  res.json({
    code,
    expiresInSeconds: 600
  });
});

app.get("/api/connections", auth, (req, res) => {
  const id = String(req.user.id);

  res.json({
    channels: db.channels.filter(
      item => item.ownerId === id
    ),
    groups: db.groups.filter(
      item => item.ownerId === id
    )
  });
});

app.get("/api/me", auth, (req, res) => {
  res.json({ user: req.user });
});

app.get("/api/ads/status", auth, (req, res) => {
  const id = String(req.user.id);

  const active = db.channels.filter(
    item => item.ownerId === id &&
      item.status === "active"
  ).length;

  res.json({
    dailyPostLimit: 3,
    activeChannels: active,
    publishingEnabled: false,
    note: "ကြော်ငြာ Campaign စနစ် မသတ်မှတ်ရသေးပါ။"
  });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, () => {
  console.log("EARN HUB running on port " + PORT);
});
