// @description Shows group DMs you share with someone
// @version 0.1.0
// @author knight069
// @permissions discord-read

const GROUP_DM_TYPE = 3;

function formatGroupName(channel) {
  if (channel.name && channel.name.trim()) return channel.name.trim();
  const names = (channel.recipients || [])
    .map((u) => u.global_name || u.username)
    .filter(Boolean);
  return names.length > 0 ? names.join(", ") : `Group ${channel.id}`;
}

async function fetchGroupDMs() {
  // Always fetch fresh on click so renamed groups and member changes show up immediately.
  const res = await phoenix.discord.get("/users/@me/channels");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = res.json();
  if (!Array.isArray(data)) return [];
  return data.filter((ch) => ch && ch.type === GROUP_DM_TYPE);
}

async function getMutualGroups(userId) {
  const groups = await fetchGroupDMs();
  return groups.filter((ch) =>
    Array.isArray(ch.recipients) && ch.recipients.some((r) => r && r.id === userId),
  );
}

function memberCountLabel(channel) {
  // recipients excludes the signed-in user
  const total = (channel.recipients?.length || 0) + 1;
  return `${total} members`;
}

async function showMutualGroupsPage(userId) {
  let groups;
  try {
    groups = await getMutualGroups(userId);
  } catch (err) {
    phoenix.log.warn("mutual-group-dms failed:", err?.message || err);
    phoenix.ui.toast(`Couldn't load groups: ${err?.message || err}`);
    return;
  }

  if (groups.length === 0) {
    phoenix.ui.toast("No mutual group DMs");
    return;
  }

  let page = null;
  const sections = groups.map((ch) => {
    const name = formatGroupName(ch);
    const link = `https://discord.com/channels/@me/${ch.id}`;
    const buttons = [];
    if (phoenix.ui.openUrl) {
      buttons.push({
        label: "Open",
        primary: true,
        onPress() {
          page?.close();
          phoenix.ui.openUrl(`discord://-/channels/@me/${ch.id}`);
        },
      });
    }
    buttons.push({
      label: "Copy Link",
      onPress() {
        phoenix.ui.copy(link);
        phoenix.ui.toast("Copied group link");
      },
    });
    buttons.push({
      label: "Copy ID",
      onPress() {
        phoenix.ui.copy(ch.id);
        phoenix.ui.toast("Copied group ID");
      },
    });
    return {
      type: "buttons",
      title: `${name} (${memberCountLabel(ch)})`,
      buttons,
    };
  });

  page = phoenix.ui.openPage({
    title: `Mutual Groups (${groups.length})`,
    sections,
  });
}

if (phoenix.ui.addMenuAction) {
  // Desktop supports right-clicking users everywhere; skip profileTab there to avoid duplicate rows.
  phoenix.ui.addMenuAction({
    target: "user",
    label: "Mutual Groups",
    visible(ctx) {
      return Boolean(ctx.userId && ctx.userId !== ctx.currentUserId);
    },
    onPress(ctx) {
      if (ctx.userId) showMutualGroupsPage(ctx.userId);
    },
  });
} else {
  phoenix.ui.addProfileTab({
    title: "Mutual Groups",
    async render(ctx) {
      if (!ctx.userId) return [{ type: "text", text: "User unavailable." }];
      let groups;
      try {
        groups = await getMutualGroups(ctx.userId);
      } catch (err) {
        return [{ type: "text", text: `Failed to load groups (${err?.message || err}).` }];
      }
      if (groups.length === 0) {
        return [{ type: "text", text: "No mutual group DMs." }];
      }
      return groups.map((ch) => ({
        type: "entry",
        title: formatGroupName(ch),
        subtitle: memberCountLabel(ch),
        text: `ID: ${ch.id}`,
        actions: [
          {
            label: "Copy ID",
            onPress() {
              phoenix.ui.copy(ch.id);
              phoenix.ui.toast("Copied group ID");
            },
          },
        ],
      }));
    },
  });
}

phoenix.onUnload(() => {});
