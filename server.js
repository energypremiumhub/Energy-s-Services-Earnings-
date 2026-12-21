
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

// Telegram Bot
const bot = new TelegramBot(TOKEN, { polling: false });

const DATA_FILE = path.join(__dirname, "data.json");

function loadDB() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      return {
        codes: data.codes || {},
        connections: data.connections || {}
      };
    }
  } catch (error) {
    console.error("Database error:", error.message);
  }

  return { codes: {}, connections: {} };
}

let db = loadDB();

function saveDB() {
  const temp = DATA_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DATA_FILE);
}

function generateCode() {
  return "EH-" + crypto.randomBytes(16).toString("hex").toUpperCase();
}

function isAdmin(member) {
  return ["administrator", "creator"].includes(member.status);
}

// Website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB",
    bot: "running"
  });
});

// Claim connection code from website
app.post("/api/connections/claim", (req, res) => {
  const code = String(req.body.code || "").trim().toUpperCase();
  const record = db.codes[code];

  if (!record) {
    return res.status(404).json({
      success: false,
      message: "Connection Code မှားနေပါတယ်။"
    });
  }

  if (record.used) {
    return res.status(409).json({
      success: false,
      message: "ဒီ Code ကို အသုံးပြုပြီးပါပြီ။"
    });
  }

  if (Date.now() > record.expiresAt) {
    delete db.codes[code];
    saveDB();

    return res.status(410).json({
      success: false,
      message: "Code သက်တမ်းကုန်သွားပါပြီ။ Bot မှာ ပြန်လုပ်ပါ။"
    });
  }

  const channelKey = String(record.chatId);

  if (db.connections[channelKey]) {
    return res.status(409).json({
      success: false,
      message: "ဒီ Channel ကို ချိတ်ဆက်ထားပြီးပါပြီ။"
    });
  }

  record.used = true;

  const channel = {
    chatId: record.chatId,
    title: record.title,
    username: record.username,
    memberCount: record.memberCount,
    ownerTelegramId: record.ownerTelegramId,
    status: "connected",
    connectedAt: new Date().toISOString()
  };

  db.connections[channelKey] = channel;
  saveDB();

  res.json({
    success: true,
    message: "Channel ချိတ်ဆက်မှု အောင်မြင်ပါတယ်။",
    channel: {
      title: channel.title,
      username: channel.username,
      memberCount: channel.memberCount,
      status: channel.status
    }
  });
});

// When user starts the bot
bot.on("message", async (msg) => {
  if (msg.chat.type !== "private" || !msg.text) return;

  if (msg.text.startsWith("/start")) {
    return bot.sendMessage(
      msg.chat.id,
      "👋 Welcome to EARN HUB!\n\n" +
      "📢 Channel ချိတ်ဆက်ရန်\n\n" +
      "1. ဒီ Bot ကို သင့် Channel ထဲ Admin ထည့်ပါ။\n" +
      "2. Bot က Channel ကို အလိုအလျောက် စစ်ဆေးပါမယ်။\n" +
      "3. အောင်မြင်ရင် Connection Code ပို့ပေးပါမယ်။\n\n" +
      "လိုအပ်ချက်များ:\n" +
      "✅ Public Channel\n" +
      "✅ Minimum 500 Members\n" +
      "✅ Post Messages Permission"
    );
  }
});

// Automatic channel admin detection
bot.on("my_chat_member", async (update) => {
  try {
    const chat = update.chat;
    const actor = update.from;
    const oldMember = update.old_chat_member;
    const newMember = update.new_chat_member;

    // Only public channels
    if (chat.type !== "channel" || !chat.username) return;

    // Detect bot becoming an administrator
    if (newMember.status !== "administrator") return;

    if (oldMember.status === "administrator") return;

    console.log("Bot added as admin:", chat.title);

    // Check person who added the bot
    const actorMember = await bot.getChatMember(chat.id, actor.id);

    if (!isAdmin(actorMember)) {
      await bot.sendMessage(
        actor.id,
        "❌ သင့် Account ကို Channel Admin အဖြစ် အတည်မပြုနိုင်ပါ။"
      ).catch(() => {});
      return;
    }

    // Check channel member count
    const memberCount = await bot.getChatMemberCount(chat.id);

    if (memberCount < 500) {
      await bot.sendMessage(
        actor.id,
        `❌ ${chat.title}\n\nMember ${memberCount} ပဲရှိပါတယ်။ အနည်းဆုံး 500 လိုအပ်ပါတယ်။`
      ).catch(() => {});
      return;
    }

    // Check bot permissions
    const me = await bot.getMe();
    const botMember = await bot.getChatMember(chat.id, me.id);

    if (!isAdmin(botMember)) return;

    if (
      botMember.status === "administrator" &&
      botMember.can_post_messages !== true
    ) {
      await bot.sendMessage(
        actor.id,
        "❌ Bot မှာ Post Messages Permission မရှိပါ။\n\nChannel Admin Settings ထဲမှာ Post Messages ကို ဖွင့်ပေးပါ။"
      ).catch(() => {});
      return;
    }

    // Check if channel already connected
    if (db.connections[String(chat.id)]) {
      await bot.sendMessage(
        actor.id,
        "ℹ️ ဒီ Channel ကို EARN HUB မှာ ချိတ်ဆက်ထားပြီးပါပြီ။"
      ).catch(() => {});
      return;
    }

    // Generate one-time connection code
    const code = generateCode();

    db.codes[code] = {
      chatId: chat.id,
      title: chat.title,
      username: chat.username,
      memberCount,
      ownerTelegramId: actor.id,
      used: false,
      expiresAt: Date.now() + 15 * 60 * 1000
    };

    saveDB();

    // Send code to person who added bot
    await bot.sendMessage(
      actor.id,
      "🎉 EARN HUB Channel Verification Successful!\n\n" +
      `📢 Channel: ${chat.title}\n` +
      `🔗 @${chat.username}\n` +
      `👥 Members: ${memberCount}\n\n` +
      "🔐 Your Connection Code:\n\n" +
      `<code>${code}</code>\n\n` +
      "Website ထဲက Connection Code နေရာမှာ ထည့်ပြီး Connect နှိပ်ပါ။\n\n" +
      "⏳ Code သက်တမ်း: 15 မိနစ်",
      { parse_mode: "HTML" }
    );

    console.log("Connection code generated for:", chat.username);

  } catch (error) {
    console.error("Channel verification error:", error.message);
  }
});

bot.on("polling_error", (error) => {
  console.error("Telegram polling error:", error.message);
});

// Start polling and server
async function start() {
  try {
    await bot.deleteWebHook();
    await bot.startPolling({
      params: {
        allowed_updates: ["message", "my_chat_member"]
      }
    });

    console.log("EARN HUB Telegram Bot started!");
  } catch (error) {
    console.error("Bot startup error:", error.message);
  }

  app.listen(PORT, () => {
    console.log("EARN HUB Backend running on port " + PORT);
  });
}

start();
