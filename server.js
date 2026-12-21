
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json());

const TOKEN = process.env.BOT_TOKEN;
const PORT = process.env.PORT || 3000;
const BOT_USERNAME = "EnergysServicesBot";

// Testing mode: Member 0 is allowed
const MIN_MEMBERS = 0;

if (!TOKEN) {
  console.error("BOT_TOKEN is missing!");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: false });
const DATA_FILE = path.join(__dirname, "data.json");

function loadDB() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    }
  } catch (e) {
    console.error(e);
  }

  return { codes: {}, connections: {} };
}

let db = loadDB();

function saveDB() {
  const temp = DATA_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DATA_FILE);
}

const pending = new Map();
const startedUsers = new Set();

function makeCode() {
  return "EH-" + crypto.randomBytes(16).toString("hex").toUpperCase();
}

function isAdmin(member) {
  return ["administrator", "creator"].includes(member.status);
}

function botKeyboard() {
  return {
    inline_keyboard: [
      [
        {
          text: "📢 Add Bot to Channel",
          url: `https://t.me/${BOT_USERNAME}?startchannel&admin=post_messages`
        }
      ],
      [
        {
          text: "👥 Add Bot to Group",
          url: `https://t.me/${BOT_USERNAME}?startgroup=connect_group`
        }
      ],
      [
        {
          text: "✓ DONE — Check Connection",
          callback_data: "check_connection"
        }
      ],
      [
        {
          text: "🌐 Open EARN HUB Website",
          url: process.env.WEBSITE_URL || "https://earn-hub-backend.onrender.com"
        }
      ]
    ]
  };
}

// -------------------------
// WEBSITE
// -------------------------

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB",
    bot: "running",
    testingMode: true
  });
});

app.post("/api/connections/claim", (req, res) => {
  const code = String(req.body.code || "").trim().toUpperCase();
  const record = db.codes[code];

  if (!record) {
    return res.status(404).json({
      success: false,
      message: "Connection Code မမှန်ပါ။"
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
      message: "Code သက်တမ်းကုန်သွားပါပြီ။"
    });
  }

  const key = String(record.chatId);

  if (db.connections[key]) {
    return res.status(409).json({
      success: false,
      message: "ဒီ Chat ကို ချိတ်ဆက်ထားပြီးပါပြီ။"
    });
  }

  record.used = true;

  db.connections[key] = {
    ...record,
    used: undefined,
    expiresAt: undefined,
    status: "connected",
    connectedAt: new Date().toISOString()
  };

  saveDB();

  res.json({
    success: true,
    message: "ချိတ်ဆက်မှု အောင်မြင်ပါပြီ။",
    channel: {
      title: record.title,
      username: record.username || "",
      memberCount: record.memberCount,
      type: record.type,
      averageViews: record.averageViews || 0,
      status: "connected"
    }
  });
});

// -------------------------
// BOT START
// -------------------------

bot.on("message", async (msg) => {
  if (msg.chat.type !== "private" || !msg.text) return;

  const userId = msg.from.id;

  if (msg.text.startsWith("/start")) {
    startedUsers.add(userId);

    return bot.sendMessage(
      msg.chat.id,
      "👋 Welcome to EARN HUB!\n\n" +
      "📢 Channel / 👥 Group ချိတ်ဆက်ရန်\n\n" +
      "1. အောက်က ခလုတ်နဲ့ Bot ကို Channel သို့မဟုတ် Group ထဲ ထည့်ပါ။\n" +
      "2. Bot ကို Administrator ပေးပါ။\n" +
      "3. ပြန်လာပြီး DONE နှိပ်ပါ။\n" +
      "4. Bot က အလိုအလျောက် စစ်ဆေးပေးပါမယ်။\n\n" +
      "လိုအပ်ချက်များ:\n" +
      "✅ Channel / Group Admin Permission\n" +
      "✅ Bot Administrator ဖြစ်ရမည်\n" +
      "✅ Channel အတွက် Post Messages Permission\n\n" +
      "🧪 TESTING MODE: Member 0 လည်း ချိတ်ဆက်နိုင်ပါတယ်။",
      botKeyboard()
    );
  }
});

// -------------------------
// DETECT BOT ADDED
// -------------------------

bot.on("my_chat_member", async (update) => {
  try {
    const chat = update.chat;
    const actor = update.from;
    const oldMember = update.old_chat_member;
    const newMember = update.new_chat_member;

    if (!["channel", "group", "supergroup"].includes(chat.type)) {
      return;
    }

    if (!isAdmin(newMember)) return;
    if (isAdmin(oldMember)) return;

    console.log("Bot added:", chat.title, chat.type);

    if (!startedUsers.has(actor.id)) {
      console.log("User must start bot first:", actor.id);
      return;
    }

    const actorMember = await bot.getChatMember(chat.id, actor.id);

    if (!isAdmin(actorMember)) {
      await bot.sendMessage(
        actor.id,
        "❌ သင့် Account ကို Chat Admin အဖြစ် အတည်မပြုနိုင်ပါ။"
      );
      return;
    }

    const me = await bot.getMe();
    const botMember = await bot.getChatMember(chat.id, me.id);

    if (!isAdmin(botMember)) return;

    if (
      chat.type === "channel" &&
      botMember.status === "administrator" &&
      botMember.can_post_messages !== true
    ) {
      await bot.sendMessage(
        actor.id,
        "❌ Channel မှာ Post Messages Permission ကို ဖွင့်ပေးပါ။"
      );
      return;
    }

    if (chat.type === "channel" && !chat.username) {
      await bot.sendMessage(
        actor.id,
        "❌ ဒီ Channel က Public Channel မဟုတ်ပါ။ Public Channel နဲ့ စမ်းသပ်ပါ။"
      );
      return;
    }

    const count = await bot.getChatMemberCount(chat.id);

    if (count < MIN_MEMBERS) {
      await bot.sendMessage(actor.id, "❌ Member မပြည့်သေးပါ။");
      return;
    }

    const key = String(chat.id);

    if (db.connections[key]) {
      await bot.sendMessage(
        actor.id,
        "ℹ️ ဒီ Channel / Group ကို ချိတ်ဆက်ထားပြီးပါပြီ။"
      );
      return;
    }

    // Save detected chat for DONE button
    pending.set(actor.id, {
      chatId: chat.id,
      title: chat.title,
      username: chat.username || "",
      type: chat.type,
      memberCount: count,
      ownerId: actor.id
    });

    await bot.sendMessage(
      actor.id,
      "✅ Bot ကို Chat ထဲမှာ Admin အဖြစ် ထည့်ပြီးပါပြီ။\n\n" +
      `📌 Name: ${chat.title}\n` +
      `👥 Members: ${count}\n` +
      `📂 Type: ${chat.type}\n\n` +
      "အခု DONE ခလုတ်ကို နှိပ်ပြီး စစ်ဆေးမှု စတင်နိုင်ပါပြီ။",
      botKeyboard()
    );

  } catch (error) {
    console.error("Admin detection error:", error.message);
  }
});

// -------------------------
// TRACK NEW CHANNEL POSTS
// -------------------------

bot.on("channel_post", (msg) => {
  try {
    const key = String(msg.chat.id);
    const connection = db.connections[key];

    if (!connection) return;

    if (!Array.isArray(connection.postViews)) {
      connection.postViews = [];
    }

    if (typeof msg.views === "number") {
      connection.postViews.push(msg.views);

      // Keep latest 100 observations
      connection.postViews = connection.postViews.slice(-100);

      connection.averageViews = Math.round(
        connection.postViews.reduce((a, b) => a + b, 0) /
        connection.postViews.length
      );

      saveDB();
    }
  } catch (error) {
    console.error("Post tracking error:", error.message);
  }
});

// -------------------------
// DONE BUTTON
// -------------------------

bot.on("callback_query", async (query) => {
  if (query.data !== "check_connection") return;

  const userId = query.from.id;
  const chatId = query.message.chat.id;

  if (query.message.chat.type !== "private") {
    return bot.answerCallbackQuery(query.id, {
      text: "Bot DM ထဲမှာ အသုံးပြုပါ။",
      show_alert: true
    });
  }

  await bot.answerCallbackQuery(query.id, {
    text: "စစ်ဆေးနေပါပြီ..."
  });

  const item = pending.get(userId);

  if (!item) {
    return bot.sendMessage(
      chatId,
      "❌ Chat မတွေ့ပါ။ Bot ကို Channel / Group ထဲ Admin ထည့်ပြီး ပြန်စမ်းပါ။",
      botKeyboard()
    );
  }

  try {
    await bot.sendMessage(
      chatId,
      "⏳ Connection ကို စစ်ဆေးနေပါတယ်...\n\n" +
      "🔄 Admin Permission\n" +
      "🔄 Member Count\n" +
      "🔄 Chat Information"
    );

    const chat = await bot.getChat(item.chatId);
    const count = await bot.getChatMemberCount(item.chatId);

    const me = await bot.getMe();

    const botMember = await bot.getChatMember(
      item.chatId,
      me.id
    );

    const ownerMember = await bot.getChatMember(
      item.chatId,
      userId
    );

    if (!isAdmin(botMember)) {
      throw new Error("Bot Admin Permission မရှိပါ။");
    }

    if (!isAdmin(ownerMember)) {
      throw new Error("သင်က Chat Admin မဟုတ်ပါ။");
    }

    if (
      chat.type === "channel" &&
      botMember.status === "administrator" &&
      botMember.can_post_messages !== true
    ) {
      throw new Error("Post Messages Permission လိုအပ်ပါတယ်။");
    }

    if (chat.type === "channel" && !chat.username) {
      throw new Error("Public Channel ဖြစ်ရန် လိုအပ်ပါတယ်။");
    }

    if (count < MIN_MEMBERS) {
      throw new Error("Member မပြည့်ပါ။");
    }

    const key = String(chat.id);

    if (db.connections[key]) {
      throw new Error("ဒီ Chat ကို ချိတ်ဆက်ထားပြီးပါပြီ။");
    }

    const code = makeCode();

    db.codes[code] = {
      chatId: chat.id,
      title: chat.title,
      username: chat.username || "",
      type: chat.type,
      memberCount: count,
      averageViews: 0,
      ownerTelegramId: userId,
      used: false,
      expiresAt: Date.now() + 15 * 60 * 1000
    };

    saveDB();
    pending.delete(userId);

    await bot.sendMessage(
      chatId,
      "🎉 EARN HUB Verification Successful!\n\n" +
      `📌 Name: ${chat.title}\n` +
      `👥 Members: ${count}\n` +
      `📂 Type: ${chat.type}\n` +
      "🛡 Admin: Verified\n\n" +
      "🔐 Connection Code:\n\n" +
      `<code>${code}</code>\n\n` +
      "Website ထဲပြန်သွားပြီး Code ထည့်ကာ Connect နှိပ်ပါ။\n\n" +
      "⏳ သက်တမ်း 15 မိနစ်",
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{
              text: "🌐 Return to EARN HUB Website",
              url: process.env.WEBSITE_URL ||
                "https://earn-hub-backend.onrender.com"
            }]
          ]
        }
      }
    );

  } catch (error) {
    await bot.sendMessage(
      chatId,
      "❌ Verification Failed\n\n" + error.message,
      botKeyboard()
    );
  }
});

// -------------------------
// START SERVER
// -------------------------

async function start() {
  try {
    await bot.deleteWebHook();

    await bot.startPolling({
      params: {
        allowed_updates: [
          "message",
          "my_chat_member",
          "callback_query",
          "channel_post"
        ]
      }
    });

    console.log("EARN HUB Bot is running!");
  } catch (error) {
    console.error("Bot startup error:", error.message);
  }

  app.listen(PORT, () => {
    console.log("EARN HUB Backend running on port " + PORT);
  });
}

start();
