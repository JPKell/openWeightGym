<!--docs
title = "Users"
summary = "Manage account identity, sign-in recovery, keys and individual access."
order = 30
covers = ["/users"]
-->
# Users

Manage account identity, sign-in recovery, keys and individual access.

## Before you start

Use [account-management access](/docs/system/abilities#ability-manage-users); administrators cannot grant access beyond their own authority.

## Do it

1. Open **Users**, select **+ Add account**, choose the group and create the required person/app identity.
2. Copy the values under **Copy now: shown once** privately. The account's panels expose **Sign-in & group**, **API keys**, **Permissions** and **Limits & tools**.
3. Review changes and use the account's save action. **Rename** preserves identity; **Move** changes its group.

When single sign-on is on, **Permissions → Single sign-on apps** gives or takes away apps for this account alone; see [Single sign-on](/docs/administration/single-sign-on#choose-who-may-use-each-app).

Use **Single sign-on → Copy sign-in ID** to [link this account to a user's existing site account](/docs/api/link-existing-site).

**Sign-in & group → Media storage** shows the account's retained original bytes by media kind.

## Limits and troubleshooting

**Make a temporary password** and **Forget their authenticator** are explicit recovery actions. **Disable**, key removal and account removal have different scopes; read the confirmation. Recreating a removed name does not inherit the former account's private work. An account's **Highest level of work** may be above or below its group's; the other limits only narrow it. App sessions can do no more than the intersection of app and person access.

## Related

[Groups](/docs/administration/groups) · [My account](/docs/web-app/my-account)

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)
