
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.BOT_TOKEN;

if (!TOKEN) {
  console.error("BOT_TOKEN is missing!");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: true });

const DATA_FILE = path.join(__dirname, "data.json");
const pending = new Map();

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return { connections: [] };
  }
}

let database = loadData();

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(database, null, 2));
}

function makeCode() {
  return crypto.randomBytes(4).toString("hex").toUpperCase();
}

function isAdmin(member) {
  return member && ["administrator", "creator"].includes(member.status);
}

async function verifyConnection(chatId, ownerId, type) {
  const chat = await bot.getChat(chatId);
  const botInfo = await bot.getMe();

  const botMember = await bot.getChatMember(chatId, botInfo.id);
  const ownerMember = await bot.getChatMember(chatId, ownerId);

  if (!isAdmin(botMember)) {
    throw new Error("Bot ကို Admin အဖြစ် ထည့်ပေးပါ။");
  }

  if (!isAdmin(ownerMember)) {
    throw new Error("သင်ဟာ ဒီ Channel / Group ရဲ့ Admin မဟုတ်ပါ။");
  }

  const existing = database.connections.find(
    item => String(item.chatId) === String(chatId)
  );

  if (existing && String(existing.ownerId) !== String(ownerId)) {
    throw new Error("ဒီ Channel / Group ကို အခြားအကောင့်တစ်ခုနဲ့ ချိတ်ထားပြီးပါပြီ။");
  }

  const connection = {
    chatId: String(chat.id),
    ownerId: String(ownerId),
    title: chat.title || "Untitled",
    username: chat.username || null,
    type,
    botStatus: botMember.status,
    ownerStatus: ownerMember.status,
    verified: true,
    verifiedAt: new Date().toISOString()
  };

  database.connections = database.connections.filter(
    item => String(item.chatId) !== String(chatId)
  );

  database.connections.push(connection);
  saveData();

  return connection;
}

async function startConnection(msg, type) {
  const ownerId = msg.from.id;
  const code = makeCode();

  pending.set(code, {
    ownerId,
    type,
    expiresAt: Date.now() + 15 * 60 * 1000
  });

  const target = type === "channel" ? "Channel" : "Group";

  await bot.sendMessage(ownerId, `🔗 EARN HUB ${target} Connection

သင့် Connection Code:

${code}

လုပ်ဆောင်ရန် -

1. @EnergysServicesBot ကို သင့် ${target} ထဲ Admin အဖြစ်ထည့်ပါ။
2. ${target} ထဲမှာ အောက်ပါ Command ကို ပို့ပါ။

/connect ${code}

သတိပြုရန် - Code သည် 15 မိနစ်အတွင်းသာ အသုံးပြုနိုင်ပါတယ်။`);
}

async function processCode(chatId, text, type, senderId = null) {
  const match = text.match(/^\/connect(?:@\w+)?\s+([A-Z0-9]{8})$/i);
  if (!match) return;

  const code = match[1].toUpperCase();
  const session = pending.get(code);

  if (!session) return;

  if (Date.now() > session.expiresAt) {
    pending.delete(code);
    if (senderId) {
      await bot.sendMessage(senderId, "❌ Code သက်တမ်းကုန်သွားပါပြီ။ /start ပြန်လုပ်ပါ။");
    }
    return;
  }

  if (session.type !== type) return;

  if (senderId && String(senderId) !== String(session.ownerId)) {
    await bot.sendMessage(chatId, "❌ ဒီ Code ကို ထုတ်ပေးထားတဲ့ User ကိုယ်တိုင် ပို့ပေးပါ။");
    return;
  }

  try {
    const result = await verifyConnection(chatId, session.ownerId, type);
    pending.delete(code);

    await bot.sendMessage(session.ownerId, `✅ ${type.toUpperCase()} ချိတ်ဆက်မှု အောင်မြင်ပါပြီ။

Name: ${result.title}
Chat ID: ${result.chatId}
Type: ${result.type}
Bot: Admin
Status: VERIFIED`);

    if (type === "group") {
      await bot.sendMessage(chatId, "✅ EARN HUB Connection Verified!");
    }
  } catch (error) {
    await bot.sendMessage(session.ownerId, `❌ ချိတ်ဆက်မှု မအောင်မြင်ပါ။

အကြောင်းရင်း: ${error.message}

Admin Permission ကို စစ်ပြီး ပြန်ကြိုးစားပါ။`);
  }
}

bot.onText(/\/start(?:\s+(\w+))?/, async (msg, match) => {
  if (msg.chat.type !== "private") return;

  const payload = match[1] || "";

  try {
    if (payload === "connect_channel") {
      await startConnection(msg, "channel");
    } else if (payload === "connect_group") {
      await startConnection(msg, "group");
    } else {
      await bot.sendMessage(msg.chat.id, `👋 Welcome to EARN HUB!

Channel ချိတ်ရန်:
/start connect_channel

Group ချိတ်ရန်:
/start connect_group`);
    }
  } catch (error) {
    console.error(error);
  }
});

bot.on("channel_post", async msg => {
  if (msg.text) {
    await processCode(msg.chat.id, msg.text, "channel");
  }
});

bot.on("message", async msg => {
  if (!msg.text || msg.chat.type === "private") return;

  if (/^\/connect(?:@\w+)?\s+/i.test(msg.text)) {
    await processCode(msg.chat.id, msg.text, "group", msg.from?.id);
  }
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB Backend",
    bot: "running"
  });
});

app.get("/", (req, res) => {
  res.send("EARN HUB Backend is running.");
});

bot.on("polling_error", error => {
  console.error("Telegram polling error:", error.message);
});

app.listen(PORT, () => {
  console.log(`EARN HUB Backend running on port ${PORT}`);
});
