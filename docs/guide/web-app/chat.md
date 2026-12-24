<!--docs
title = "Chat"
summary = "Keep text conversations, choose models, add attachments and retry answers."
order = 20
covers = ["/chat"]
-->
# Chat

Keep a conversation with a permitted model or compare two models side by side.

## Start a conversation {#chat}

1. Open **Text chat**, choose a model beside **Send**, and enter your message.
2. Open **Options** before sending if you need a **System prompt**, attachments or a **Comparison model**.
3. Select **Send**. Continue in the same conversation or choose **New conversation** in the sidebar.

The model picker uses reported capabilities: embedding, reranking, classifier and media-only models are excluded from Text chat. A model name alone does not establish suitability.

## Options and keys {#chat-options}

| Control | Use |
|---|---|
| **Comparison model** | Start a new comparison with a second permitted model. |
| **Attach → Choose** | Add images or text files. Image input requires a model that supports it; JavaScript enables uploads. |
| **Reasoning** | Request reasoning behavior where the selected model supports it. |
| **System prompt** | Set instructions for this conversation. |
| **temperature**, **top_k**, **top_p**, **min_p** | Leave blank to use the model's own sampling values. |
| **Temporary** | Appears only when your account may use the installation's no-log mode. |
| **Plugin conversation** | Choose fresh supplied history or a persistent agent session for a plugin model. |

Enter sends on a desktop keyboard; Shift+Enter adds a line. On phones, Enter adds a line. In a kept conversation, options are saved a moment after you change them (**Saving…**, then **Saved.** under the panel) and carry into follow-ups; **Ask again** has its own **Options**, which edit the same values. The model you choose is remembered for that conversation in this browser. Attachment policy is shown beside **Attach**; administrators can inspect its [generated defaults](/docs/operations/settings-reference).

## Your conversations {#chat-list}

Use **Find a conversation** in the sidebar. Double-click a title, or press F2 on it or on the conversation's heading, to rename it; **Save** applies the new name and Escape keeps the old one. The bin asks once more (**Del?**) before it deletes; it disarms after ten seconds or with Escape.

Opening another conversation keeps what you had typed, your model and options in the one you left, until you send them or leave the page; Back and Forward move between the conversations you opened. On screens narrower than the sidebar layout, open **Conversations** above the conversation.

## Limits and troubleshooting

Answers are formatted as Markdown, including tables and struck-through text; HTML a model writes is shown as text, never run. Each code block and each answer has **Copy**. The page follows an answer while it is written only while you are at the end of the page: scroll up to read and it stays where you are. The message box moves out of the way while you scroll back up and returns when you scroll down.

**Stop** interrupts the current reply and asks once more first; **Ask again** retries the latest prompt. A model may need to load or its compute node may need to wake. If no models appear, ask an administrator to grant model access. Automatic conversation expiry follows site policy; it preserves active answers. Older context can be summarized while original messages remain visible.

## Related

[Your first chat](/docs/getting-started/first-chat) · [Tools and Tool chat](/docs/web-app/tools) · [API keys](/docs/web-app/api-keys)
