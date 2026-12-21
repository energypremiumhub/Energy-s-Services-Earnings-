
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.BOT_TOKEN;
const BOT_USERNAME = (process.env.BOT_USERNAME || "EnergysServicesBot").replace("@", "");
const MIN_CHANNEL_MEMBERS = 500;

if (!TOKEN) {
  console.error("BOT_TOKEN is missing in Render Environment!");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, {
  polling: {
    params: {
      allowed_updates: ["message", "channel_post"]
    }
  }
});

app.use(express.json());
app.use(express.static(__dirname));

const DB_FILE = path.join(__dirname, "data.json");

let db = {
  pending: {},
  completed: {},
  connections: []
};

function loadDatabase() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const saved = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      db = {
        pending: saved.pending || {},
        completed: saved.completed || {},
        connections: saved.connections || []
      };
    }
  } catch (error) {
    console.error("Database loading error:", error.message);
  }
}

function saveDatabase() {
  const temp = DB_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DB_FILE);
}

loadDatabase();

function makeCode() {
  let code;

  do {
    code = crypto.randomBytes(4).toString("hex").toUpperCase();
  } while (db.pending[code] || db.completed[code]);

  return code;
}

function isAdmin(member) {
  return member &&
    ["creator", "administrator"].includes(member.status);
}

// Generate a connection code through Bot DM
async function createConnection(chatId, type) {
  const code = makeCode();

  db.pending[code] = {
    code,
    ownerId: String(chatId),
    type,
    createdAt: Date.now()
  };

  saveDatabase();

  const instructions = type === "channel"
    ? [
        "📢 CHANNEL CONNECTION",
        "",
        "1. မိမိပိုင် Channel ကိုဖွင့်ပါ။",
        "2. EARN HUB Bot ကို Administrator ထည့်ပါ။",
        "3. Channel ထဲမှာ အောက်ပါ Command ကို ပို့ပါ။",
        "",
        `/connect ${code}`,
        "",
        "⚠️ Channel မှာ Member 500 ပြည့်ရပါမယ်။",
        "⚠️ Connection Code ကို အခြားသူကို မပေးပါနဲ့။"
      ].join("\n")
    : [
        "👥 GROUP CONNECTION",
        "",
        "1. မိမိ Group ကိုဖွင့်ပါ။",
        "2. EARN HUB Bot ကို Administrator ထည့်ပါ။",
        "3. Group ထဲမှာ အောက်ပါ Command ကို ပို့ပါ။",
        "",
        `/connect ${code}`,
        "",
        "⚠️ Connection Code ကို အခြားသူကို မပေးပါနဲ့။"
      ].join("\n");

  await bot.sendMessage(chatId, instructions);
}

// Start command
bot.onText(/^\/start(?:@\w+)?(?:\s+(.*))?$/, async (msg, match) => {
  if (msg.chat.type !== "private") return;

  const parameter = (match[1] || "").trim();

  try {
    if (parameter === "connect_channel") {
      await createConnection(msg.chat.id, "channel");
      return;
    }

    if (parameter === "connect_group") {
      await createConnection(msg.chat.id, "group");
      return;
    }

    await bot.sendMessage(
      msg.chat.id,
      [
        "👋 Welcome to EARN HUB!",
        "",
        "Telegram Channel နဲ့ Group တွေကို EARN HUB နဲ့ ချိတ်ဆက်နိုင်ပါတယ်။",
        "",
        "📢 Channel ချိတ်ရန် Website မှ Connect Channel ကိုနှိပ်ပါ။",
        "👥 Group ချိတ်ရန် Website မှ Connect Group ကိုနှိပ်ပါ။",
        "",
        "EARN HUB by Energy"
      ].join("\n")
    );
  } catch (error) {
    console.error("Start command error:", error.message);
  }
});

// Verify and connect a chat
async function connectChat(chat, code, senderId) {
  const pending = db.pending[code];

  if (!pending) {
    return {
      success: false,
      message: "❌ Invalid or expired connection code."
    };
  }

  if (Date.now() - pending.createdAt > 15 * 60 * 1000) {
    delete db.pending[code];
    saveDatabase();

    return {
      success: false,
      message: "⌛ Connection code expired. Please generate a new code."
    };
  }

  const isChannel = chat.type === "channel";
  const isGroup = ["group", "supergroup"].includes(chat.type);

  if (!isChannel && !isGroup) {
    return {
      success: false,
      message: "❌ This chat type is not supported."
    };
  }

  if (pending.type === "channel" && !isChannel) {
    return {
      success: false,
      message: "❌ This code is for a Channel, not a Group."
    };
  }

  if (pending.type === "group" && !isGroup) {
    return {
      success: false,
      message: "❌ This code is for a Group, not a Channel."
    };
  }

  if (isGroup && String(senderId) !== pending.ownerId) {
    return {
      success: false,
      message: "❌ Please connect using the Telegram account that requested this code."
    };
  }

  try {
    const me = await bot.getMe();

    // Confirm the bot is an administrator
    const botMember = await bot.getChatMember(chat.id, me.id);

    if (!isAdmin(botMember)) {
      return {
        success: false,
        message: "❌ Please add EARN HUB Bot as an Administrator first."
      };
    }

    // Confirm the requesting account is a chat administrator
    const owner = await bot.getChatMember(chat.id, pending.ownerId);

    if (!isAdmin(owner)) {
      return {
        success: false,
        message: "❌ The Telegram account that requested this code must be a Channel/Group Admin."
      };
    }

    let memberCount = null;

    if (isChannel) {
      memberCount = await bot.getChatMemberCount(chat.id);

      if (memberCount < MIN_CHANNEL_MEMBERS) {
        return {
          success: false,
          message:
            `❌ Channel Member မပြည့်သေးပါ။\n` +
            `လက်ရှိ Members: ${memberCount}\n` +
            `လိုအပ်သော Members: ${MIN_CHANNEL_MEMBERS}`
        };
      }
    }

    const connection = {
      id: String(chat.id),
      ownerId: pending.ownerId,
      title: chat.title || "Telegram Chat",
      username: chat.username || "",
      type: isChannel ? "channel" : "group",
      memberCount,
      status: "Active",
      connectedAt: new Date().toISOString()
    };

    const oldIndex = db.connections.findIndex(
      item => item.id === connection.id
    );

    if (oldIndex >= 0) {
      db.connections[oldIndex] = connection;
    } else {
      db.connections.push(connection);
    }

    db.completed[code] = connection;
    delete db.pending[code];

    saveDatabase();

    try {
      await bot.sendMessage(
        pending.ownerId,
        [
          "✅ EARN HUB CONNECTION SUCCESSFUL!",
          "",
          `Name: ${connection.title}`,
          `Type: ${connection.type}`,
          memberCount === null ? "" : `Members: ${memberCount}`,
          "",
          "Your Telegram chat is now connected."
        ].filter(Boolean).join("\n")
      );
    } catch (error) {
      console.log("Owner notification unavailable:", error.message);
    }

    return {
      success: true,
      message: "✅ EARN HUB နဲ့ ချိတ်ဆက်မှု အောင်မြင်ပါပြီ။"
    };

  } catch (error) {
    console.error("Connection verification error:", error.message);

    return {
      success: false,
      message:
        "❌ Verification failed. Please check the Bot Admin permissions and try again."
    };
  }
}

// Group commands
bot.on("message", async msg => {
  if (!msg.text || msg.chat.type === "private") return;

  const match = msg.text.trim().match(
    /^\/connect(?:@[\w]+)?\s+([A-F0-9]{8})$/i
  );

  if (!match) return;

  const result = await connectChat(
    msg.chat,
    match[1].toUpperCase(),
    msg.from?.id
  );

  try {
    await bot.sendMessage(msg.chat.id, result.message);
  } catch (error) {
    console.error("Group reply error:", error.message);
  }
});

// Channel commands
bot.on("channel_post", async msg => {
  if (!msg.text) return;

  const match = msg.text.trim().match(
    /^\/connect(?:@[\w]+)?\s+([A-F0-9]{8})$/i
  );

  if (!match) return;

  const result = await connectChat(
    msg.chat,
    match[1].toUpperCase(),
    null
  );

  // Notify the owner in private chat
  const pendingCode = match[1].toUpperCase();

  if (!result.success) {
    const pending = db.pending[pendingCode];

    if (pending) {
      try {
        await bot.sendMessage(pending.ownerId, result.message);
      } catch (error) {
        console.error("Owner notification error:", error.message);
      }
    }
  }
});

// Website configuration
app.get("/api/config", (req, res) => {
  res.json({
    success: true,
    botUsername: BOT_USERNAME,
    minimumChannelMembers: MIN_CHANNEL_MEMBERS
  });
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "EARN HUB Backend",
    bot: "running"
  });
});

// Check connection using private code
app.get("/api/status/:code", (req, res) => {
  const code = String(req.params.code || "").toUpperCase();

  if (!/^[A-F0-9]{8}$/.test(code)) {
    return res.status(400).json({
      success: false,
      message: "Invalid code format."
    });
  }

  const connection = db.completed[code];

  if (connection) {
    return res.json({
      success: true,
      connected: true,
      connection
    });
  }

  const pending = db.pending[code];

  if (!pending) {
    return res.json({
      success: true,
      connected: false,
      message: "Code not found or expired."
    });
  }

  res.json({
    success: true,
    connected: false,
    message: "Waiting for Telegram connection."
  });
});

// Public status of the service
app.get("/api", (req, res) => {
  res.json({
    service: "EARN HUB",
    status: "online"
  });
});

// Website
app.get("/", (req, res) => {
  const indexFile = path.join(__dirname, "index.html");

  if (!fs.existsSync(indexFile)) {
    return res.status(404).send(
      "index.html not found. Put index.html in the same folder as server.js."
    );
  }

  res.sendFile(indexFile);
});

// Unknown routes
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Not found"
  });
});

bot.on("polling_error", error => {
  console.error("Telegram polling error:", error.message);
});

bot.getMe()
  .then(me => {
    console.log("EARN HUB Bot connected:", me.username);
  })
  .catch(error => {
    console.error("Telegram Bot error:", error.message);
  });

app.listen(PORT, () => {
  console.log("EARN HUB server running on port " + PORT);
});
