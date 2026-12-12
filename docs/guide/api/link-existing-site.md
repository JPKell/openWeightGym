<!--docs
title = "Link an existing site to single sign-on"
summary = "Map existing site users to their stable openWeightGym sign-in IDs."
order = 35
covers = []
-->
# Link an existing site to single sign-on

Keep each user's existing site account and its data. Use openWeightGym's OpenID Connect issuer to sign the user in.

## Migrate existing users

1. Confirm or create the person's account in **Users**. Open its **Single sign-on** card and select **Copy sign-in ID**. This is the `sub` claim in that person's ID token and stays the same when the account is renamed.
2. Add a nullable, unique `owg_sub` column to the site's user table. Write the copied ID to the verified person's existing row. Repeat for each person being migrated.
3. [Register the site as an app](/docs/administration/single-sign-on#register-an-app). Set its exact callback URL and allowed groups. Leave **May use models on a person’s behalf** clear and omit `owg-models` from the scope request.
4. Configure the site's OIDC client from issuer discovery and follow the [app-builder sign-in contract](/docs/api/app-builder#app-sso). After validating the ID token for the configured issuer and client, look up the existing site user by its `owg_sub` value and start the site's session. For an unmapped ID, refuse sign-in and have an administrator verify and create the mapping.
5. Verify that sign-in reaches the same site account and its existing data. After verifying the migrated users, remove the former password login and password column.

The mapping stays in the site's database.
