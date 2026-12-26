<!--docs
title = "Groups"
summary = "Set shared abilities, model/tool access and inherited limits."
order = 40
covers = ["/groups"]
-->
# Groups

Set shared abilities, model/tool access and inherited limits.

## Before you start

Use [group-management access](/docs/system/abilities#ability-manage-groups). The [Abilities reference](/docs/system/abilities) describes every available permission.

## Do it

1. Open **Groups**, select **+ Add group**, or choose an existing group.
2. Review **What members may do**, **Limits and signing in**, **Uploads and content limits**, and **Models and tools**.
3. Save the selected group. Use **Members** when moving accounts to a different group.

Each group has its own address, `/groups/NAME`, and **Find a group** and its filter stay in the address. Everything on the group's page is typed together and sent with **Save NAME**; what you type stays with each group while you look at another, until you save it, select **Discard** or leave the page.

When single sign-on is on, **What members may do → Single sign-on apps** ticks the apps members may sign in to; see [Single sign-on](/docs/administration/single-sign-on#choose-who-may-use-each-app).

## Limits and troubleshooting

A new group allows nothing until configured. **Signed-in session** hours are above 0 and at most 8760 (one year); a group saved earlier with more ends its sessions after a year. Individual account overrides can further alter or narrow effective access. Blank content-limit overrides inherit live global policy; explicit values remain subject to catalogue validation. Deleting a group and moving its members are separate actions; review both before confirming. A group page left open in another tab cannot bring back a group that was removed: saving it says the group no longer exists and saves nothing. Nor can it undo a change saved since it opened: the save is refused and changes nothing, and what you typed stays on the page, over the latest settings, to review and save again.

You cannot change the group you are in, nor a group that allows more than you may. A superuser can change their own group, but it keeps **superuser**: without it they could not change it back. Changes beyond that are made on the control node with the `weightroom group` command.

**Offline grants** under **Limits and signing in** sets the lifetime in whole days. The default is 90, the maximum is 36,500, and 0 bars offline authorization and refresh. Ordinary sign-ins still use **Signed-in session**.

## Related

[Users](/docs/administration/users) · [Settings reference](/docs/operations/settings-reference)

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)
