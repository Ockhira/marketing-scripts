# Marketing scripts

Free scripts and Sheets from Ockhira for Google Ads, GA4, Search Console, HubSpot, Shopify and email. Each folder holds the files and a README; each README links to the full write-up on ockhira.com.

Maintained by Ockhira. Contributor: Amit Kumar.

## Run it safely

Every script here reads exports or reports and writes a review file, a log or a Sheet. Before you schedule one:

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

Each folder's README says how to make the first run for that script.

## Paid search and Google Ads

- [AI Max can pay off in one ad group and leak money in the next. Judge it on the campaign average and you will miss both.](scripts/google-ads-ai-max-ad-group-cpa-script/) ([write-up](https://ockhira.com/blog/google-ads-ai-max-ad-group-cpa-script/))
- [Audit Google Ads AI Max URL control before changing campaign settings](scripts/google-ads-ai-max-control-audit/) ([write-up](https://ockhira.com/blog/google-ads-ai-max-control-audit/))
- [Brand searches can hide inside your non-brand campaigns. A monthly script shows how much.](scripts/google-ads-brand-term-leakage-script/) ([write-up](https://ockhira.com/blog/google-ads-brand-term-leakage-script/))
- [Budget-limited Target CPA campaigns now bid toward the target you set. A weekly script lists the ones set too loose.](scripts/google-ads-loose-target-budget-limited-script/) ([write-up](https://ockhira.com/blog/google-ads-loose-target-budget-limited-script/))
- [Check Customer Match freshness before audiences go quiet](scripts/google-ads-customer-match-readiness-audit/) ([write-up](https://ockhira.com/blog/google-ads-customer-match-readiness-audit/))
- [Converting search terms you never targeted keep paying. A weekly script lists the ones worth a keyword.](scripts/google-ads-converting-search-term-harvest-script/) ([write-up](https://ockhira.com/blog/google-ads-converting-search-term-harvest-script/))
- [Did that target change work? A monthly script compares cost per conversion before and after, learning period excluded.](scripts/google-ads-bid-strategy-change-post-mortem-script/) ([write-up](https://ockhira.com/blog/google-ads-bid-strategy-change-post-mortem-script/))
- [Display placements get judged one campaign at a time. A weekly Google Ads script ranks every app, site and channel against its own campaign's CPA.](scripts/google-ads-placement-exclusion-review-script/) ([write-up](https://ockhira.com/blog/google-ads-placement-exclusion-review-script/))
- [Google Ads budget pacing script: find overspend before month-end](scripts/google-ads-budget-pacing-script/) ([write-up](https://ockhira.com/blog/google-ads-budget-pacing-script/))
- [Google Ads conversion actions can stop recording overnight. A daily script flags them before bidding learns from the gap.](scripts/google-ads-conversion-action-silent-drop-script/) ([write-up](https://ockhira.com/blog/google-ads-conversion-action-silent-drop-script/))
- [Google Ads conversion values can break while the conversion count looks fine. A daily script flags the change before value bidding learns from it.](scripts/google-ads-conversion-value-drift-script/) ([write-up](https://ockhira.com/blog/google-ads-conversion-value-drift-script/))
- [Google Ads offline conversion upload errors: check the file before you upload](scripts/google-ads-offline-conversion-upload-errors/) ([write-up](https://ockhira.com/blog/google-ads-offline-conversion-upload-errors/))
- [Google rates RSA headlines Low one ad at a time. A weekly script ranks every Low asset in the account by the spend behind it.](scripts/google-ads-rsa-low-asset-replacement-script/) ([write-up](https://ockhira.com/blog/google-ads-rsa-low-asset-replacement-script/))
- [How to build a Google Ads negative keyword review queue from a search terms export](scripts/google-ads-negative-keyword-review-queue/) ([write-up](https://ockhira.com/blog/google-ads-negative-keyword-review-queue/))
- [Keywords with clicks and no conversions keep billing. A weekly script ranks them against their own campaign's CPA.](scripts/google-ads-keyword-waste-review-script/) ([write-up](https://ockhira.com/blog/google-ads-keyword-waste-review-script/))
- [Meta charged you for leads your sales team never saw. Match the forms to your CRM before the data expires at 90 days.](scripts/meta-leads-missing-from-crm-script/) ([write-up](https://ockhira.com/blog/meta-leads-missing-from-crm-script/))
- [One flipped conversion setting can halve your Smart Bidding CPA on paper while every campaign stays the same. Check the goal setup every week.](scripts/google-ads-conversion-goal-change-watch-script/) ([write-up](https://ockhira.com/blog/google-ads-conversion-goal-change-watch-script/))
- [One search term served by two ad groups can cost twice as much per conversion in one. A weekly script lists the ad groups to block.](scripts/google-ads-search-term-overlap-routing-script/) ([write-up](https://ockhira.com/blog/google-ads-search-term-overlap-routing-script/))
- [Part of your Shopping catalogue never gets shown. A weekly script lists which products, and why.](scripts/google-ads-shopping-zero-traffic-product-script/) ([write-up](https://ockhira.com/blog/google-ads-shopping-zero-traffic-product-script/))
- [Performance Max and Standard Shopping can serve the same product, and Ad Rank picks which one pays. A weekly script names the campaign that should own it.](scripts/google-ads-shopping-product-campaign-overlap-script/) ([write-up](https://ockhira.com/blog/google-ads-shopping-product-campaign-overlap-script/))
- [Performance Max can win searches you hold as exact match keywords. Add a negative before you find out why, and you may lose the search entirely.](scripts/performance-max-exact-match-overlap-script/) ([write-up](https://ockhira.com/blog/performance-max-exact-match-overlap-script/))
- [Performance Max spend drifts between channels. A weekly script flags the shifts your results didn't follow.](scripts/performance-max-channel-spend-drift-script/) ([write-up](https://ockhira.com/blog/performance-max-channel-spend-drift-script/))
- [Search Partners can cost more per conversion than Google Search in the same campaign. A monthly script shows where.](scripts/google-ads-search-partners-cpa-gap-script/) ([write-up](https://ockhira.com/blog/google-ads-search-partners-cpa-gap-script/))
- [Shopping products with clicks and no sales keep billing. A weekly script lists them before the month closes.](scripts/google-ads-shopping-product-waste-script/) ([write-up](https://ockhira.com/blog/google-ads-shopping-product-waste-script/))
- [Shopping spend on products that cannot show is easy to miss. A weekly script joins status to spend and lists them.](scripts/google-ads-shopping-ineligible-product-spend-script/) ([write-up](https://ockhira.com/blog/google-ads-shopping-ineligible-product-spend-script/))
- [Some hours and devices convert at twice your CPA. A weekly script finds them and says whether you can act.](scripts/google-ads-daypart-device-cpa-gap-script/) ([write-up](https://ockhira.com/blog/google-ads-daypart-device-cpa-gap-script/))
- [Two primary actions can count one sale twice. A script lists the settings that inflate your conversions.](scripts/google-ads-conversion-action-counting-audit-script/) ([write-up](https://ockhira.com/blog/google-ads-conversion-action-counting-audit-script/))
- [Your best Shopping product may be winning one click in five while the budget feeds weaker ones. Check click share before you raise spend.](scripts/google-ads-shopping-click-share-script/) ([write-up](https://ockhira.com/blog/google-ads-shopping-click-share-script/))
- [Your Google Ads CPA can rise when no campaign gets worse. Split the change before you touch a bid.](scripts/google-ads-cpa-change-decomposition-script/) ([write-up](https://ockhira.com/blog/google-ads-cpa-change-decomposition-script/))
- [Your Shopping labels go stale the week you set them. A script lists the products that changed tier.](scripts/google-ads-shopping-product-performance-tier-script/) ([write-up](https://ockhira.com/blog/google-ads-shopping-product-performance-tier-script/))

## Analytics and attribution

- [Audit GA4 conversion imports before Smart Bidding sees them](scripts/ga4-google-ads-conversion-import-audit/) ([write-up](https://ockhira.com/blog/ga4-google-ads-conversion-import-audit/))
- [Audit GA4 referral drift before changing attribution settings](scripts/ga4-unwanted-referral-drift-audit/) ([write-up](https://ockhira.com/blog/ga4-unwanted-referral-drift-audit/))
- [Audit Google Ads landing pages for dropped gclid](scripts/google-ads-gclid-readiness-audit/) ([write-up](https://ockhira.com/blog/google-ads-gclid-readiness-audit/))
- [Audit Google tag coverage gaps before changing site code](scripts/google-tag-coverage-gap-audit/) ([write-up](https://ockhira.com/blog/google-tag-coverage-gap-audit/))
- [Audit Shopify and GA4 purchase records before tracking changes](scripts/shopify-ga4-purchase-reconciliation-audit/) ([write-up](https://ockhira.com/blog/shopify-ga4-purchase-reconciliation-audit/))
- [GA4 can rank your best campaign third because its links were tagged three ways. Merge the spellings before you move its budget.](scripts/ga4-utm-naming-audit-script/) ([write-up](https://ockhira.com/blog/ga4-utm-naming-audit-script/))
- [Has a GA4 key event gone quiet? A daily heartbeat for the events you bid on.](scripts/ga4-key-event-silent-drop-heartbeat/) ([write-up](https://ockhira.com/blog/ga4-key-event-silent-drop-heartbeat/))
- [How to audit GA4 Unassigned and (not set) traffic with a local script](scripts/ga4-unassigned-traffic-audit-script/) ([write-up](https://ockhira.com/blog/ga4-unassigned-traffic-audit-script/))
- [How to audit HubSpot source mismatches from a contact export](scripts/hubspot-source-mismatch-audit-script/) ([write-up](https://ockhira.com/blog/hubspot-source-mismatch-audit-script/))

## SEO and Search Console

- [Audit Shopify Markets canonicals and hreflang](scripts/shopify-markets-hreflang-audit/) ([write-up](https://ockhira.com/blog/shopify-markets-hreflang-audit/))
- [Old URLs from your last migration still need their redirects. A daily check that names the ones that broke.](scripts/legacy-url-redirect-map-heartbeat/) ([write-up](https://ockhira.com/blog/legacy-url-redirect-map-heartbeat/))
- [One deleted line in robots.txt can block your whole site from Google, and the edit looks like a tidy-up. Check who can still crawl what.](scripts/robots-txt-monitoring-script/) ([write-up](https://ockhira.com/blog/robots-txt-monitoring-script/))
- [Search Console indexing changes are a queue problem. Build the queue first.](scripts/search-console-indexing-delta-alert/) ([write-up](https://ockhira.com/blog/search-console-indexing-delta-alert/))
- [Sitemap URLs that redirect, 404 or say noindex. A daily check that finds them before Search Console does.](scripts/sitemap-url-indexability-heartbeat/) ([write-up](https://ockhira.com/blog/sitemap-url-indexability-heartbeat/))
- [Two of your own pages are splitting the same query. Find them before you merge.](scripts/search-console-cannibalization-script/) ([write-up](https://ockhira.com/blog/search-console-cannibalization-script/))
- [Which pages are closest to page one? A Search Console striking-distance queue.](scripts/search-console-striking-distance-page-queue/) ([write-up](https://ockhira.com/blog/search-console-striking-distance-page-queue/))
- [Which pages lost clicks, and why? A Search Console triage queue that names the cause.](scripts/search-console-page-decay-triage-queue/) ([write-up](https://ockhira.com/blog/search-console-page-decay-triage-queue/))
- [Which queries are new this month? An emerging-query list from two Search Console exports.](scripts/search-console-emerging-query-discovery-queue/) ([write-up](https://ockhira.com/blog/search-console-emerging-query-discovery-queue/))

## Lifecycle, CRM and email

- [Audit HubSpot non-HubSpot forms before hidden source fields disappear](scripts/hubspot-non-hubspot-form-audit/) ([write-up](https://ockhira.com/blog/hubspot-non-hubspot-form-audit/))
- [Audit Klaviyo UTM drift before the next send](scripts/how-to-audit-klaviyo-utm-drift/) ([write-up](https://ockhira.com/blog/how-to-audit-klaviyo-utm-drift/))
- [How to detect Brevo deliverability drops by recipient domain](scripts/brevo-domain-deliverability-alert/) ([write-up](https://ockhira.com/blog/brevo-domain-deliverability-alert/))
- [HubSpot bills unsubscribed and bounced marketing contacts until the update date. This audit lists them before it.](scripts/hubspot-billable-marketing-contact-waste-audit/) ([write-up](https://ockhira.com/blog/hubspot-billable-marketing-contact-waste-audit/))
- [Is this contact in your CRM twice? A near-duplicate queue for contact exports.](scripts/crm-near-duplicate-contact-queue/) ([write-up](https://ockhira.com/blog/crm-near-duplicate-contact-queue/))
- [Lead response time starts at assignment, so routing delays never show. This queue starts the clock at create date.](scripts/crm-speed-to-lead-breach-queue/) ([write-up](https://ockhira.com/blog/crm-speed-to-lead-breach-queue/))
- [Which HubSpot sends need a deliverability review? A regression queue that waits for the data.](scripts/hubspot-email-deliverability-regression-queue/) ([write-up](https://ockhira.com/blog/hubspot-email-deliverability-regression-queue/))
- [Your pipeline counts deals whose close date has already passed. A weekly sheet lists them by the amount at stake.](scripts/crm-stale-deal-pipeline-hygiene-queue/) ([write-up](https://ockhira.com/blog/crm-stale-deal-pipeline-hygiene-queue/))

## Conversion rate optimization

- [Build a Microsoft Clarity friction review queue](scripts/microsoft-clarity-friction-review-queue/) ([write-up](https://ockhira.com/blog/microsoft-clarity-friction-review-queue/))

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](LICENSE).
