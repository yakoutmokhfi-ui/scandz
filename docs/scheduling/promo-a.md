# PROMO-A v1 — promotion en pourcentage sur UN produit

**Statut : DRAFT.** Aucun merge, aucun déploiement, aucune migration appliquée
(Production, Preprod, Supabase hébergé), aucune donnée marchand modifiée.
Aucun résultat de ce document ne vaut autorisation de merge ou de déploiement :
contre-audit indépendant (Cat Turing) puis décision CIO distincte.

- Dépôt : `yakoutmokhfi-ui/scandz`
- Base : `main` = `bd385722a339629176b33d1b0650ff2f48335850` (arbre `628548f9149be6a492965ae81d40aeac43a6f8b1`), merge de la PR #232
- Branche : `feature/promo-a-product-percentage` — PR **DRAFT**
- Hors périmètre respecté : promo catégorie/catalogue, montant fixe, lots (« 3 pour 10 € »), codes promo (PROMO-B, non commencé), promo par client.

## 1. Fichiers

| Fichier | Rôle |
|---|---|
| `supabase/DRAFT-lot-promo-a-product-percentage-v1.sql` | Migration (idempotente, DRAFT, non appliquée) |
| `supabase/DRAFT-lot-promo-a-product-percentage-v1-ROLLBACK.sql` | Rollback testé |
| `supabase/tests/b5/bootstrap.mjs` | **Modifié, additif** : option `withBtreeGist` (défaut inchangé) |
| `tests/promo-a-product-percentage-sql.test.ts` | Preuves PGlite des règles R1–R10 |
| `tests/promo-a-client-logic.test.ts` | Logique client pure, charge `create_order`, WhatsApp |
| `tests/promo-a-customer-ui.dom.test.ts` | DOM client (carte produit, ligne d'économie) |
| `tests/promo-a-merchant-ui.dom.test.ts` | DOM marchand (page Promotions) |
| `lib/promotions.ts`, `lib/services/promotions.ts`, `lib/promotion-form.ts` | Logique pure + services |
| `components/PromoPrice.tsx`, `components/PromoSavingsLine.tsx` | Affichage |
| `components/MenuItemCard.tsx`, `OptionModal.tsx`, `CartPanel.tsx`, `MenuView.tsx` | Intégration client |
| `lib/services/order-payload.ts`, `orders.ts`, `lib/whatsapp.ts`, `lib/i18n.ts` | Charge, erreur typée, message WhatsApp, libellés fr/en/ar/nl |
| `app/dashboard/promotions/page.tsx`, `app/dashboard/catalogue/page.tsx` | Page marchand ; bouton « Mettre en promo » sur la fiche produit |

**Non modifiés** : `lib/services/availability.ts`, `lib/availability-payload.ts`,
`resolve_delivery_fulfillment` (md5 vérifié identique avant/après par le test R8).

## 2. Conception

- `create_order` n'est **pas copiée** : trois ancres uniques (même technique que B5), pin md5 du corps attendu, `create or replace` via `pg_get_functiondef` → signature, `SECURITY DEFINER`, `search_path` et ACL conservés (testé). Prérequis : **B5 appliquée** (chaîne B1 → B234 → B5).
- `resolve_product_price(restaurant_id, product_id, mode_code, at)` est **interne** (aucun droit pour `anon`/`authenticated`), jointe à `menu_categories.restaurant_id` : un `product_id` forgé d'un autre tenant ne renvoie aucune ligne.
- Une seule instant `at` par commande (`clock_timestamp()` pris à l'entrée de `create_order`).
- Écritures uniquement par RPC marchand (`create_product_promotion`, `set_product_promotion_active`, `end_product_promotion_now`, `delete_product_promotion`, `list_merchant_product_promotions`) gardées par `has_role_in(owner, manager)` ou opérateur Scanym. Lecture de la table par RLS pour les membres. Le public lit uniquement `get_restaurant_public_promotions(slug)` (montants calculés par le serveur).
- Une promotion est **immuable** sauf `is_active`/`ends_at` (trigger) : modifier = désactiver + recréer ; `promotion_id` détermine donc pourcentage et modes.

## 3. Règles R1–R10 et test qui les prouve

Fichier SQL : `tests/promo-a-product-percentage-sql.test.ts` (PGlite, aucune connexion distante).

| Règle | Preuve |
|---|---|
| R1 table, bornes 1–90, période, modes non vides, RLS, pas d'écriture directe | « R1 table shape, bounds and RLS… », « R1 immutability… » |
| R2 une promo active par produit/période, `PROMO_A_OVERLAP` ; `[)` adjacent accepté ; inactif ignoré ; réactivation chevauchante refusée | « R2 overlap refused… » (inclut le refus par la contrainte brute) |
| R3 prix de référence jamais modifié | « R3/R4/R5 resolve_product_price… » (dernière assertion) |
| R4 arrondi half-up serveur ; le client n'envoie aucun prix | « R4 half-up rounding on edge cases » ; « R6/R4 order: tampered client price ignored… » ; `tests/promo-a-client-logic.test.ts` (charge sans prix) |
| R5 actif, `starts_at <= at < ends_at`, mode couvert | « R3/R4/R5… » : actif, inactif, expiré, futur, mode non couvert, bornes incluse/exclue |
| R6 snapshot de ligne (`reference_price`, `promotion_id`, pourcentage, `unit_price`, `line_total`), sous-total = Σ lignes | « R6/R4 order… » ; « non-regression… » |
| R7 expiration entre panier et validation → `PROMO_A_PRICE_CHANGED`, lignes en `detail`, aucune commande, aucun numéro consommé | « R7 price changed between cart and validation… » ; DOM/wiring : `promo-a-client-logic` (reconfirmation, panier conservé) |
| R8 remise livraison sur sous-total APRÈS promos ; résolveur non modifié | « R8 delivery threshold discount… » (105 € avant / 84 € après, seuil 100 € → frais 6,90 € non remisé ; md5 résolveur identique) |
| R9 suppression refusée si référencée (`PROMO_A_REFERENCED_BY_ORDER` + FK) ; désactivation acceptée ; commande validée intacte | « R9 deletion refused… » |
| R10 > 50 % avertissement non bloquant ; hors 1–90 refus bloquant | SQL : `warning_over_50` + `PROMO_A_INVALID_PERCENTAGE` ; DOM : « R10: > 50 % shows a NON blocking warning… », « client guards refuse 0 %, 91 %… » |
| Isolation multi-tenant | « multi-tenant isolation: forged product_id… » |
| Accès (anon, staff, non-membre, opérateur) | « access control… » |
| « Terminer maintenant » | « « Terminer maintenant »… » (promo en cours : `ends_at = now()` ; à venir : désactivée) |
| Hygiène migration (ACL inchangée, aucun trigger désactivé, ré-exécution idempotente) | « migration hygiene… » |
| Rollback | « rollback: restores create_order byte-for-byte… » |

Cas d'arrondi demandés (≥ 3) : `4,69 € × 50 %` → 2,345 → **2,35** ; `19,99 € × 50 %` → 9,995 → **10,00** ; `0,01 € × 90 %` → 0,001 → **0,00** ; plus `2,01 × 50 %` → 1,01, `0,05 × 90 %` → 0,01, `9,99 × 1 %` → 9,89.

UI client (catalogue / fiche / panier) : prix de référence barré, prix remisé, badge « −X % », « Vous économisez X € » — `tests/promo-a-customer-ui.dom.test.ts`. UI marchand (liste en cours/à venir, « Terminer maintenant », pré-remplissage « aujourd'hui → fermeture ou 23:59 », rôle staff en lecture seule) — `tests/promo-a-merchant-ui.dom.test.ts`.

## 4. Commandes reproductibles

```
cd <checkout de feature/promo-a-product-percentage>   # node_modules installés (npm ci)
export NEXT_PUBLIC_SUPABASE_URL=https://placeholder.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=placeholder
node --experimental-strip-types --import ./tests/register.mjs --test tests/promo-a-product-percentage-sql.test.ts
node --experimental-strip-types --import ./tests/register.mjs --test tests/promo-a-client-logic.test.ts
node --experimental-strip-types --import ./tests/register.mjs --test tests/promo-a-customer-ui.dom.test.ts
node --experimental-strip-types --import ./tests/register.mjs --test tests/promo-a-merchant-ui.dom.test.ts
npx tsc --noEmit
npx next build
npm test
```

## 5. Règles jugées discutables (signalées, NON changées)

1. **R4 ↔ R7.** Détecter « le prix a changé depuis le panier » suppose que le serveur sache ce que le client a vu, alors que R4 interdit au client d'envoyer un prix. Implémentation (v1.1, après audit R1) : le client envoie `expected_promotion_id` et, pour une ligne en promotion uniquement, `expected_unit_price` (prix AFFICHÉ). Cette valeur sert **uniquement à comparer** : elle n'est jamais facturée ni stockée (le tarif reste celui du serveur, R4). Le serveur refuse si la promotion résolue diffère OU si le prix unitaire résolu diffère de celui affiché (prix catalogue modifié sous la même promotion), et un prix attendu absent sur une ligne promue est refusé (fail-closed). Une clé absente vaut « aucune promotion vue » : un client **non mis à jour** commandant un produit en promotion est refusé (`PROMO_A_PRICE_CHANGED`) plutôt que facturé silencieusement. À valider.
2. **`0,01 € × 90 % = 0,00 €`.** La règle littérale produit une ligne gratuite ; non bloquée. Un plancher à 0,01 € serait à décider par le CIO.
3. **Sous-total arrondi par ligne.** `line_total = round(unit_price × quantité, 2)` et sous-total = Σ lignes (R6). Identique à l'existant pour des prix à 2 décimales ; pour un prix catalogue à 3 décimales (`menu_items.price` est un `numeric` sans contrainte), l'ancien code arrondissait la somme, pas chaque ligne (écart ≤ 1 centime).
4. **Prix de référence figé à 2 décimales** (`order_items.reference_price numeric(12,2)`).
5. **Le pourcentage se nomme `promotion_percentage`** sur `order_items` (le nom `percentage` seul y serait ambigu) ; même rôle que `percentage` de R6.
6. **« Terminer maintenant »** sur une promotion pas encore commencée la **désactive** (`ends_at` doit rester > `starts_at`).
7. **Heure de fermeture** : aucun horaire structuré n'existe (`opening_hours` est un texte libre). Elle n'est déduite que si toutes les plages trouvées finissent à la même heure ; sinon 23:59. Heure locale du navigateur du marchand.
8. **Mode(s) de vente** : une promotion couvre des modes ; un produit peut être promu en retrait et non en livraison.
9. **Lecture publique** : `get_restaurant_public_promotions` est appelable par `anon` (c'est la source d'affichage) ; elle ne divulgue que ce que `create_order` facturerait à l'instant. Aucune autre RPC nouvelle n'est accessible sans rôle marchand.
10. **Onglet de navigation non ajouté** : `tests/csdj-bo1-nav.dom.test.ts` fige neuf onglets ; la page est atteinte depuis la fiche produit du catalogue. Un onglet « Promotions » demanderait de modifier ce test (décision à part).

## 6. Limites restantes

- **Empreinte md5 à confirmer côté hébergé.** `dffdcb4a14555780f3b8b510b494b1e6` (corps de `create_order` post-B5) et `91531a809117e3dc882b005c6e372774` (résolveur post-B5) sont calculées dans la chaîne PGlite isolée. Un pré-vol hébergé **en lecture seule** doit les confirmer avant toute application ; la migration refuse sinon (`SCANYM_SCHEMA_DRIFT`). Elle suppose B5 appliquée, état hébergé **non vérifié**.
- Extension `btree_gist` requise (`create extension if not exists`) : disponibilité hébergée non vérifiée.
- Pas de harnais DOM du `CartPanel` complet (1 200 lignes, nombreuses dépendances) : la ligne d'économie et le bloc prix sont testés comme composants (`PromoSavingsLine`, `PromoPrice`), le câblage dans `CartPanel`/`MenuView` par tests de source ciblés.
- Reçu, facture PDF, courriel et tableau de bord affichent le `unit_price`/`line_total` figés (donc remisés) ; ils n'affichent ni le prix barré ni le badge (hors périmètre).
- Aucun test E2E navigateur réel ; aucune vérification sur un Supabase hébergé (interdite par le mandat).
- Le rollback **refuse** de s'exécuter si une ligne de commande référence une promotion (le snapshot R6 serait perdu) ; il faut alors une décision CIO.

## 7. RED → GREEN et comparaison `npm test`

**RED** : les 4 fichiers de tests PROMO-A copiés sur `main` (`bd385722`, sans la fonctionnalité) échouent tous (`# tests 4 / # pass 0 / # fail 4` : migration et modules absents).
**GREEN** (branche, commit d'implémentation `12b66b509a16cd0fb71dbaf37f6a327d90178125`) : SQL 16/16, logique client 7/7, DOM client 8/8, DOM marchand 11/11.

Suite complète `npm test`, mêmes variables d'environnement factices, comparée **par identité de test** (fichier > nom) :

| | `main` bd385722 | branche 12b66b50 |
|---|---|---|
| tests | 7 054 | 7 096 |
| ok | 6 942 | 6 984 |
| en échec | 39 | 39 |

- **Échecs persistants : 39** (les mêmes 39 identités des deux côtés ; non masqués, non modifiés — DOM CCLT, navigation, tests de non-modification de périmètre, etc.).
- **Nouveaux échecs : 0. Tests disparus : 0. Tests réparés : 0.**
- **Nouveaux tests : 42, tous ok** (16 + 7 + 8 + 11).
- Aucun test existant n'a été modifié, supprimé ni réécrit. Seul fichier d'aide touché : `supabase/tests/b5/bootstrap.mjs`, de façon additive (option `withBtreeGist`, défaut inchangé).

Un premier passage complet avait révélé 165 échecs nouveaux : l'appel d'affichage `get_restaurant_public_promotions` levait une exception dans les doubles `supabase.rpc` de tests DOM existants et vidait le menu. Corrigé à la source (`getPublicPromotions` n'échoue jamais : repli sur `[]`, le prix du catalogue reste affiché et le serveur refuse tout prix affiché faux) — pas en modifiant les tests. La suite complète a été rejouée intégralement après correction (résultats ci-dessus).

## 7 bis. Réponse à l'audit Turing R1 (FAIL sur `467831a6`)

| Constat | Correction | Preuve (RED sur ancien code → GREEN) |
|---|---|---|
| P1 prix 15 € → 30 € sans reconfirmation | `expected_unit_price` comparé côté serveur (migration, rollback resynchronisé, `order-payload.ts`) | `AUDIT P1 : même promotion, prix catalogue modifié…` (SQL) ; payload (logic) |
| P2 réponse tardive de A après bascule vers B | `load` refuse un établissement non courant ; `act`/`submit` s'arrêtent si l'établissement a changé (cause : `beginRequest` adopte l'id demandé) | `AUDIT P2 : réponse tardive de A…` (DOM) |
| P2 sous-catégories absentes du sélecteur | produits des sous-catégories aplatis dans le sélecteur et la présélection | `AUDIT P2 : les produits des sous-catégories…` (DOM) |
| P2 ré-application SQL efface une restriction | préflight fail-closed : si un objet PROMO-A existe, empreinte du corps + droits `anon`/`authenticated`/public + politique doivent correspondre, sinon `SCANYM_SCHEMA_DRIFT` avant toute écriture ; `create_order` d'un ancien patch refusé | `AUDIT P2 réapplication…` (SQL) |
| P2 rollback supprime une statistique tierce / casse une fonction | préflight fail-closed `PROMO_A_ROLLBACK_REFUSED` : tout objet non PROMO-A dépendant des 3 colonnes (pg_depend, statistiques étendues, corps de fonctions) | `AUDIT P2 rollback…` (SQL) |

Les trois tests SQL AUDIT échouent 3/3 sur les anciens scripts (`/tmp/promo-logs/red-audit-sql.tap`) ; les deux tests DOM échouaient (RED) avant la correction de la page. Suite complète rejouée sur le nouveau SHA (comparaison par identité vs main `bd385722`) : 7 106 tests, 6 994 ok, 39 en échec ; mêmes 39 persistants, 0 nouvel échec, 0 disparu, 47 nouveaux tests tous ok (`/tmp/promo-logs/full-branch-r2.tap`). Totaux ciblés après correction : 19 SQL + 7 logique + 8 UI client + 13 UI commerçant = 47/47. Les empreintes (md5) de `create_order` pré-PROMO-A restent restaurées à l'identique par le rollback.

## 8. Contrôle

- `npx tsc --noEmit` : propre. `npx next build` : réussi (`/dashboard/promotions` générée).
- Aucune connexion distante, aucun SQL hébergé, aucun secret.
