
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
  console.error("BOT_TOKEN မရှိပါ။ Render Environment Variables မှာ ထည့်ပါ။");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: true });

const DATA_FILE = path.join(__dirname, "data.json");

function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    }
  } catch (err) {
    console.error("Database read error:", err.message);
  }

  return { pending: {}, codes: {}, connections: [] };
}

let db = loadData();

function saveData() {
  const tempFile = DATA_FILE + ".tmp";
  fs.writeFileSync(tempFile, JSON.stringify(db, null, 2));
  fs.renameSync(tempFile, DATA_FILE);
}

const pending = new Map();

function makeCode() {
  return "EH-" + crypto.randomBytes(16).toString("hex").toUpperCase();
}

function isUsername(value) {
  return /^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value);
}

async function getChannel(username) {
  const chat = await bot.getChat(username);

  if (chat.type !== "channel" || !chat.username) {
    throw new Error("Public Telegram Channel မဟုတ်ပါ။");
  }

  return chat;
}

async function getMemberCount(chatId) {
  return await bot.getChatMemberCount(chatId);
}

async function isAdmin(chatId, userId) {
  const member = await bot.getChatMember(chatId, userId);
  return ["creator", "administrator"].includes(member.status);
}

async function checkBotPermission(chatId) {
  const me = await bot.getMe();
  const member = await bot.getChatMember(chatId, me.id);

  if (!["administrator", "creator"].includes(member.status)) {
    return { ok: false, reason: "Bot ကို Channel Admin အဖြစ် ထည့်ပေးပါ။" };
  }

  if (member.status === "administrator" &&
      member.can_post_messages !== true) {
    return {
      ok: false,
      reason: "Bot Admin Permission ထဲက Post Messages ကို ဖွင့်ပေးပါ။"
    };
  }

  return { ok: true };
}

// Website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB Backend",
    bot: "running"
  });
});

// Website က One-time Code ကို ဒီ API နဲ့ ချိတ်မယ်
app.post("/api/connections/claim", (req, res) => {
  const code = String(req.body.code || "").trim().toUpperCase();

  if (!code) {
    return res.status(400).json({
      success: false,
      message: "Connection Code ထည့်ပါ။"
    });
  }

  const record = db.codes[code];

  if (!record) {
    return res.status(404).json({
      success: false,
      message: "Code မှားနေပါတယ်။"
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
    saveData();

    return res.status(410).json({
      success: false,
      message: "Code သက်တမ်းကုန်သွားပါပြီ။ Bot မှာ ပြန်လုပ်ပါ။"
    });
  }

  const alreadyConnected = db.connections.some(
    item => item.chatId === record.chatId
  );

  if (alreadyConnected) {
    record.used = true;
    saveData();

    return res.status(409).json({
      success: false,
      message: "ဒီ Channel ကို ချိတ်ဆက်ထားပြီးပါပြီ။"
    });
  }

  record.used = true;

  const connection = {
    id: crypto.randomUUID(),
    chatId: record.chatId,
    title: record.title,
    username: record.username,
    memberCount: record.memberCount,
    ownerTelegramId: record.ownerTelegramId,
    connectedAt: new Date().toISOString(),
    status: "connected"
  };

  db.connections.push(connection);
  saveData();

  return res.json({
    success: true,
    message: "Channel ချိတ်ဆက်မှု အောင်မြင်ပါတယ်။",
    channel: {
      title: connection.title,
      username: connection.username,
      memberCount: connection.memberCount,
      status: connection.status
    }
  });
});

// Bot welcome
bot.onText(/^\/start(?:\s+connect_channel)?$/, async (msg) => {
  if (msg.chat.type !== "private") return;

  pending.delete(msg.from.id);

  await bot.sendMessage(
    msg.chat.id,
    "👋 Welcome to EARN HUB!\n\n" +
    "Channel ချိတ်ဆက်ရန် သင့် Public Channel Username ကို ပို့ပါ။\n\n" +
    "ဥပမာ - @MyChannel\n\n" +
    "လိုအပ်ချက် - အနည်းဆုံး Member 500 ရှိရပါမယ်။"
  );
});

// Bot DM messages
bot.on("message", async (msg) => {
  if (msg.chat.type !== "private" || !msg.text) return;

  const userId = msg.from.id;
  const text = msg.text.trim();

  if (text.startsWith("/start")) return;

  if (text === "/cancel") {
    pending.delete(userId);
    return bot.sendMessage(msg.chat.id, "လုပ်ဆောင်မှုကို ပယ်ဖျက်လိုက်ပါပြီ။");
  }

  if (text === "/done") {
    const item = pending.get(userId);

    if (!item) {
      return bot.sendMessage(
        msg.chat.id,
        "အရင်ဆုံး Channel Username ပို့ပေးပါ။ /start ကိုနှိပ်ပါ။"
      );
    }

    try {
      const chat = await bot.getChat(item.chatId);
      const count = await getMemberCount(chat.id);

      if (count < 500) {
        return bot.sendMessage(
          msg.chat.id,
          `❌ Member ${count} ပဲရှိပါတယ်။ အနည်းဆုံး 500 လိုအပ်ပါတယ်။`
        );
      }

      const ownerIsAdmin = await isAdmin(chat.id, userId);

      if (!ownerIsAdmin) {
        return bot.sendMessage(
          msg.chat.id,
          "❌ သင်က ဒီ Channel ရဲ့ Admin မဟုတ်ပါဘူး။ Channel Admin ဖြစ်တဲ့ Account နဲ့ ပြန်လုပ်ပါ။"
        );
      }

      const permission = await checkBotPermission(chat.id);

      if (!permission.ok) {
        return bot.sendMessage(msg.chat.id, "❌ " + permission.reason);
      }

      const code = makeCode();

      db.codes[code] = {
        chatId: chat.id,
        title: chat.title,
        username: chat.username,
        memberCount: count,
        ownerTelegramId: userId,
        used: false,
        expiresAt: Date.now() + 15 * 60 * 1000
      };

      saveData();
      pending.delete(userId);

      return bot.sendMessage(
        msg.chat.id,
        "✅ Channel စစ်ဆေးမှု အောင်မြင်ပါပြီ။\n\n" +
        `📢 Channel: ${chat.title}\n` +
        `👥 Members: ${count}\n\n` +
        "🔐 သင့် Connection Code:\n\n" +
        code + "\n\n" +
        "ဒီ Code ကို Website ရဲ့ Connect Channel နေရာမှာ ထည့်ပါ။\n" +
        "⏳ Code သက်တမ်း 15 မိနစ် ဖြစ်ပါတယ်။"
      );
    } catch (err) {
      console.error("Channel verification error:", err.message);
      return bot.sendMessage(
        msg.chat.id,
        "❌ Channel ကို စစ်ဆေးလို့မရပါ။ Bot ကို Admin ထည့်ထားကြောင်းနဲ့ Permission ကို ပြန်စစ်ပါ။"
      );
    }
  }

  // Receive channel username
  if (isUsername(text)) {
    try {
      const chat = await getChannel(text);
      const count = await getMemberCount(chat.id);

      if (count < 500) {
        return bot.sendMessage(
          msg.chat.id,
          `❌ ${chat.title} မှာ Member ${count} ပဲရှိပါတယ်။ အနည်းဆုံး 500 လိုအပ်ပါတယ်။`
        );
      }

      pending.set(userId, {
        chatId: chat.id,
        title: chat.title,
        username: chat.username
      });

      return bot.sendMessage(
        msg.chat.id,
        "✅ Channel ကို တွေ့ပါပြီ။\n\n" +
        `📢 ${chat.title}\n` +
        `🔗 @${chat.username}\n` +
        `👥 Members: ${count}\n\n` +
        "အခု EARN HUB Bot ကို Channel ထဲမှာ Administrator အဖြစ် ထည့်ပါ။\n\n" +
        "လိုအပ်တဲ့ Permission:\n" +
        "✅ Post Messages\n\n" +
        "Bot ကို Admin ထည့်ပြီးသွားရင် ဒီ Bot DM ထဲမှာ /done ပို့ပါ။\n\n" +
        "ပယ်ဖျက်ရန် /cancel"
      );
    } catch (err) {
      console.error("Channel lookup error:", err.message);
      return bot.sendMessage(
        msg.chat.id,
        "❌ Public Channel ကို ရှာမတွေ့ပါ။ Username ကို ပြန်စစ်ပါ။\nဥပမာ - @MyChannel"
      );
    }
  }

  return bot.sendMessage(
    msg.chat.id,
    "Public Channel Username ပို့ပေးပါ။ ဥပမာ - @MyChannel"
  );
});

bot.on("polling_error", (err) => {
  console.error("Telegram polling error:", err.message);
});

app.listen(PORT, () => {
  console.log(`EARN HUB Backend running on port ${PORT}`);
});
