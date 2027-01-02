<!--docs
title = "My account"
summary = "Manage sign-ins, preferences, personal notices and account activity."
order = 120
covers = ["/account", "/account/appearance", "/account/audio", "/account/workspace", "/account/privacy", "/account/logs"]
-->
# My account

Use the account menu to change your own preferences and security choices.

## Do it

1. Select your name, then **My account**. **Account** shows your group, sign-in expiry and active devices.
2. To change a password, fill **Current password**, **New password** and **Confirm new password**, then select **Change password**. This ends your other sign-ins. Too many wrong current passwords lock this, and only this, for a while: you can still sign in.
3. Review **Your sign-ins**. **Sign out…** ends one other sign-in; **Sign out other devices…** ends the others after confirmation.
4. Review **Single sign-on** and **Offline grants** for apps you reached through this console's sign-in. **Sign out…** ends a shared sign-in in every app it reached; **Revoke** ends an app's offline access.
5. With phone access, **Phone numbers** verifies up to three numbers by SMS: enter the number, select **Send verification code**, then enter the six-digit code and select **Verify number**.
6. **Media storage** shows the original retained bytes for images, audio, video and uploads.

Every My account page shows **At a glance** beside it: your account, group, authenticator and how many application keys you have.

## Options

| Page | Use |
|---|---|
| **API keys** | Manage application credentials in the [API keys guide](/docs/web-app/api-keys). |
| **Appearance** | Choose a theme and light or dark in **Themes**; it applies at once and belongs to this account in this browser, reaching its other open tabs. Until you choose one you see the site's default; **Use default** goes back to it, and to later changes of it. **Display & accessibility** (machine meters, **Text size** and **Motion**) follows the account on every page; **Discard changes** returns to what is saved. |
| **Audio** | Choose the download format, speech and transcription models, voice and autoplay that Music, Sounds, Voice generation and Transcribe start from. |
| **Workspace** | Choose **Open after sign-in**, **Default chat model or role**, **Time zone**, **Date format** and **Clock**; **Timestamp preview** shows the result before you save. Times are shown in that zone and named by its offset from UTC, such as "12:59 UTC−7", rather than an abbreviation such as PDT or MST. Existing chats keep their selected model. For Civitai preview controls, see [Downloads](/docs/model-guides/downloads#civitai-previews). |
| **Alerts & privacy** | Choose personal notices and optional delivery; inspect **My delivery status**, **Recent notices** and **Data & access**. |
| **Logs** | Review your own usage and activity. **Search activity** filters as you type; the search, event type and page stay in the address. |

## Privacy and troubleshooting {#privacy}

Personal preferences do not change permissions or retained-record policies. **Export my preferences** includes account and audio preferences; it excludes credentials, requests and conversation content. A default page or model can disappear when permission or platform policy changes. Your administrator controls password rules and authenticator requirements; contact them if you lose your authenticator and have no recovery code.

Docs **Ask** keeps unanswered question text anonymously for documentation improvements, with a count and last-asked time. Administrators can dismiss entries. This list contains no account or answer; avoid private details in questions. Ask conversation history stays in the browser tab, while normal request usage/logging still applies.

## Related

[API keys](/docs/web-app/api-keys) · [Find your way](/docs/getting-started/navigation)

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)
