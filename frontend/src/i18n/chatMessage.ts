/**
 * A message to another chat: the line in the chat that sent it and the name over it in the chat that
 * got it. Without a title, the name is a handed-over task's (`handover.from`), and Open is a
 * handover card's (`handover.open`).
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "chat_message.to": "Message to “{title}”",
    "chat_message.to_unnamed": "Message to another chat",
    "chat_message.waits": "waits for you",
    "chat_message.sent": "sent",
    "chat_message.joined": "joined its reply",
    "chat_message.not_sent": "not sent",
    "chat_message.not_sent_why": "not sent. {why}",
    "chat_message.no_answer": "the reply ended before an answer came",
    "chat_message.from": "From {agent} in “{title}”",
    "chat_message.retry":
      "This turn sent another chat a message. Retrying does not take it back, and asks you before another one goes out.",

    "chat_message.refused.no_such_chat": "No chat has that title",
    "chat_message.refused.several_chats": "More than one chat fits",
    "chat_message.refused.own_chat": "That is this chat itself",
    "chat_message.refused.empty": "The message is empty",
    "chat_message.refused.too_long": "The message is too long to show whole",
    "chat_message.refused.command": "It starts like a command",
    "chat_message.refused.hidden_text": "It has characters a card cannot show",
    "chat_message.refused.not_read": "The list of chats could not be read",
    "chat_message.refused.declined": "You said no",
    "chat_message.refused.not_sent": "That chat did not take it",
    "chat_message.refused.unknown": "may not have arrived. Look in that chat",
  },
});
