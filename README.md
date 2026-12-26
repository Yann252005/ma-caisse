# Ma Caisse

Budget, business, épargne et tâches. Application web installable (PC et téléphone) avec comptes, mode hors connexion et notifications.

## Variables à régler dans Railway

| Variable | Obligatoire | Valeur |
|---|---|---|
| `DATABASE_URL` | Oui | `${{Postgres.DATABASE_URL}}` |
| `CONTACT_EMAIL` | Conseillé | Votre e-mail d'assistance, visible par les utilisateurs |
| `PUBLIC_URL` | Si vous avez votre propre nom de domaine | `https://votre-domaine.com` |
| `BREVO_API_KEY` | Pour « Mot de passe oublié » | Clé API Brevo |
| `MAIL_EXPEDITEUR` | Pour « Mot de passe oublié » | Adresse d'envoi validée dans Brevo |

Les tables et les clés de notification se créent toutes seules au premier démarrage.
`/sante` indique si la base est reliée (`"base":true`).

N'écrivez jamais de mot de passe ni de clé dans les fichiers : utilisez les variables Railway.
