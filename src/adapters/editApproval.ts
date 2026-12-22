import { randomUUID } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, type ButtonInteraction, type MessageCreateOptions, type MessageEditOptions } from "discord.js";
import type { Speaker } from "../core/types.js";

type Outcome = "approved" | "declined" | "expired" | "cancelled";
type Send = (message: MessageCreateOptions) => Promise<{ edit(message: MessageEditOptions): Promise<unknown> }>;

const PREFIX = "edit-approval";
const MAX_REQUEST_LENGTH = 1700; // Leaves room for the heading inside Discord's 2000 characters.
const OUTCOME_TEXT: Record<Outcome, string> = {
  approved: "✅ Approved. Working on it.",
  declined: "❌ Declined. No files were changed.",
  expired: "⌛ Expired. No files were changed.",
  cancelled: "⏹️ Cancelled. No files were changed.",
};

// Holds each edit until the bot's owner presses a button. Everything except an
// explicit approval, including a failure to post the buttons, means no edit.
export class EditApproval {
  private readonly pending = new Map<string, { guildId: string; settle: (outcome: Outcome) => void }>();
  private ownerId: string | undefined;
  constructor(private readonly timeoutMs = 90_000) {}

  setOwner(ownerId: string | undefined) { this.ownerId = ownerId; }

  async request(guildId: string, speaker: Speaker, text: string, send: Send): Promise<boolean> {
    const heading = `**${escapeMarkdown(speaker.displayName)}** asked for a file change:`;
    // The owner must see the whole request, with nothing hidden by formatting.
    const shown = escapeMarkdown(text);
    if (shown.length > MAX_REQUEST_LENGTH) {
      await send({ content: "That change request is too long to show for approval. Please shorten it.", allowedMentions: { parse: [] } });
      return false;
    }
    const id = randomUUID();
    const decision = new Promise<Outcome>(resolve => {
      const timer = setTimeout(() => settle("expired"), this.timeoutMs);
      const settle = (outcome: Outcome) => { clearTimeout(timer); this.pending.delete(id); resolve(outcome); };
      this.pending.set(id, { guildId, settle });
    });
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${PREFIX}:approve:${id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`${PREFIX}:decline:${id}`).setLabel("Decline").setStyle(ButtonStyle.Secondary),
    );
    try {
      const message = await send({ content: `${heading}\n>>> ${shown}`, components: [buttons], allowedMentions: { parse: [] } });
      const outcome = await decision;
      await message.edit({ content: `${OUTCOME_TEXT[outcome]}\n${heading}\n>>> ${shown}`, components: [], allowedMentions: { parse: [] } })
        .catch((error: unknown) => console.warn(`[approval] could not update message: ${error instanceof Error ? error.message : String(error)}`));
      return outcome === "approved";
    } finally {
      this.pending.get(id)?.settle("cancelled");
    }
  }

  async handleButton(i: ButtonInteraction): Promise<void> {
    const [prefix, action, id] = i.customId.split(":");
    if (prefix !== PREFIX) return;
    if (!this.ownerId || i.user.id !== this.ownerId) { await i.reply({ content: "Only the bot's owner can approve or decline file changes.", ephemeral: true }); return; }
    const request = this.pending.get(id);
    if (!request) { await i.reply({ content: "This request is no longer waiting for an answer.", ephemeral: true }); return; }
    request.settle(action === "approve" ? "approved" : "declined");
    await i.deferUpdate();
  }

  cancel(guildId: string) {
    for (const request of [...this.pending.values()]) if (request.guildId === guildId) request.settle("cancelled");
  }
}
