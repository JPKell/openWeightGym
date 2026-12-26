<!--docs
title = "Telephone and Voice status"
summary = "Configure telephone admission and inspect Voice readiness."
order = 90
covers = ["/system/voice/telephone", "/system/voice/status"]
-->
# Telephone and Voice status

Configure telephone admission and inspect Voice readiness.

## Do it

1. Follow the maintained [Telephone setup guide](/docs/operations/telephone) for accounts, public routes, caller access and simulation.
   On **Telephone**, the navigator lists each number, then **Setup** and **Test and activity**; the choice stays in the address (`?number=…`). Unsent changes to a number stay while you switch, and a dot marks the numbers that have them; typed credentials and PINs are cleared after every save or check, and saved ones are never shown again. Up and Down move between the choices.
2. Open **Voice status** to inspect gateway entries, profile readiness and recent admission outcomes. Choose a way in (Browser, Desktop, Phone, Hermes) on the left to see its details; the choice stays in the address (`?way=telephone`). The page refreshes every five seconds and waits while you have text selected or the tab is hidden. **End call** asks for a second click before it ends a call; the answer ("Call ended.", "Call is ending." or "That call has already ended.") shows above the counts.
3. Use recorded rejection reasons and current node readiness when investigating a failed call.

## Limits and troubleshooting

Status reads do not start a call or prove microphone/audio-device behavior. A simulated call is distinct from a real telephone/device test. Public telephone routes and private console/browser routes have different access boundaries. Review the exact call identity before an offered end-call action.

## Related

[Voice chat](/docs/web-app/voice-chat) · [Media settings](/docs/administration/media)
