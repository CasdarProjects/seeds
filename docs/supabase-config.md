# Configuration sécurité du Dashboard Supabase — Portail CASDAR (seeds)
- [x] **Site URL (Auth → URL Configuration) :** `https://casdarprojects.github.io/seeds/` (URL canonique fixe).
- [x] **Redirect URLs autorisées :** liste stricte limitée à `https://casdarprojects.github.io/seeds/**` (aucun joker `*.github.io`).
- [x] **Flux Auth PKCE :** `flowType: 'pkce'` imposé par le client JS ; aucun jeton de session dans le fragment `#` d'URL.
- [x] **Anti-robot serveur (Auth → Bot and Abuse Protection) :** **Cloudflare Turnstile** activé avec clé secrète vérifiée côté Auth.
- [x] **Mots de passe (Auth → Providers → Email) :** longueur minimale réglée à **8 caractères** côté serveur Supabase Auth.
- [x] **Changements sensibles :** *Confirm email* à l'inscription et *Secure email change* (double validation ancien + nouvel e-mail) actifs.
- [ ] **Options avancées (à cocher si activées) :** filtre des mots de passe compromis (*HIBP*) et *MFA TOTP* sur les comptes Admin/Master.
- [x] **Edge Function `notams-drone` :** vérification JWT active (`verify_jwt = true`), rôle vérifié dans `public.profils` et clés dans *Secrets*.
- [x] **Storage `casdar-geo` & RLS :** RLS active sur toutes les tables ; écriture Storage limitée par projet (`qgis/{slug}`, `fires/{slug}`).
