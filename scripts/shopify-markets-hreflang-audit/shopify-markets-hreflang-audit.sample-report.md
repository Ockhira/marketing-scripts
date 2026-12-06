# Shopify Markets Hreflang Audit

As of date: 2026-09-03

## Summary

- Pages scanned: 6
- Pages with findings: 5
- Findings: 13

## Findings by issue type

- canonical_not_self_referencing: 2
- duplicate_hreflang_code: 1
- identical_meta_description_across_market_variants: 4
- identical_title_across_market_variants: 4
- missing_x_default: 1
- multiple_canonical_urls: 1

## Review queue

### HIGH · multiple_canonical_urls

- Page: https://example.com/collections/sale
- Canonical: https://example.com/collections/sale | https://example.com/en-ca/collections/sale
- Source file: collections/sale.html
- Reason: The page exposes 2 canonical tags and 2 distinct canonical destinations, which can create conflicting signals.
- Recommended review: Remove duplicate canonical output from themes or SEO apps so each page renders one self-referencing canonical.

### HIGH · canonical_not_self_referencing

- Page: https://example.com/en-ca/
- Canonical: https://example.com/
- Source file: en-ca/index.html
- Reason: The observed URL resolves to `https://example.com/en-ca/` but the canonical points to `https://example.com/`. Shopify Markets expects each localized page to canonically reference itself.
- Recommended review: Review market-specific templates, translation apps, or manual canonical overrides on this page.

### HIGH · canonical_not_self_referencing

- Page: https://example.com/en-ca/products/serum
- Canonical: https://example.com/products/serum
- Source file: en-ca/products/serum.html
- Reason: The observed URL resolves to `https://example.com/en-ca/products/serum` but the canonical points to `https://example.com/products/serum`. Shopify Markets expects each localized page to canonically reference itself.
- Recommended review: Review market-specific templates, translation apps, or manual canonical overrides on this page.

### HIGH · duplicate_hreflang_code

- Page: https://example.com/collections/sale
- Canonical: https://example.com/collections/sale
- Source file: collections/sale.html
- Reason: The hreflang code `en-us` appears multiple times with destinations: https://example.com/collections/sale, https://example.com/en-ca/collections/sale.
- Recommended review: Keep one authoritative source of hreflang output. Mixed theme and app output is the first thing to check.

### MEDIUM · missing_x_default

- Page: https://example.com/en-ca/
- Canonical: https://example.com/
- Source file: en-ca/index.html
- Reason: The page includes market hreflang tags but no `x-default` fallback for the primary market selector or default storefront.
- Recommended review: Confirm the default market URL is present as `x-default` on each localized page.

### LOW · identical_title_across_market_variants

- Page: https://example.com/
- Canonical: https://example.com/
- Source file: index.html
- Reason: Market variants in the same hreflang cluster share the same title: `Example Store Home`. Pages: https://example.com/, https://example.com/en-ca/.
- Recommended review: If these markets target different regions, localize the title so search engines have a clearer market signal.

### LOW · identical_title_across_market_variants

- Page: https://example.com/en-ca/
- Canonical: https://example.com/
- Source file: en-ca/index.html
- Reason: Market variants in the same hreflang cluster share the same title: `Example Store Home`. Pages: https://example.com/, https://example.com/en-ca/.
- Recommended review: If these markets target different regions, localize the title so search engines have a clearer market signal.

### LOW · identical_title_across_market_variants

- Page: https://example.com/en-ca/products/serum
- Canonical: https://example.com/products/serum
- Source file: en-ca/products/serum.html
- Reason: Market variants in the same hreflang cluster share the same title: `Vitamin C Serum`. Pages: https://example.com/en-ca/products/serum, https://example.com/products/serum.
- Recommended review: If these markets target different regions, localize the title so search engines have a clearer market signal.

### LOW · identical_title_across_market_variants

- Page: https://example.com/products/serum
- Canonical: https://example.com/products/serum
- Source file: products/serum.html
- Reason: Market variants in the same hreflang cluster share the same title: `Vitamin C Serum`. Pages: https://example.com/en-ca/products/serum, https://example.com/products/serum.
- Recommended review: If these markets target different regions, localize the title so search engines have a clearer market signal.

### LOW · identical_meta_description_across_market_variants

- Page: https://example.com/
- Canonical: https://example.com/
- Source file: index.html
- Reason: Market variants in the same hreflang cluster share the same meta description. Pages: https://example.com/, https://example.com/en-ca/.
- Recommended review: Localize meta descriptions when the market pages serve different regions or currencies.

### LOW · identical_meta_description_across_market_variants

- Page: https://example.com/en-ca/
- Canonical: https://example.com/
- Source file: en-ca/index.html
- Reason: Market variants in the same hreflang cluster share the same meta description. Pages: https://example.com/, https://example.com/en-ca/.
- Recommended review: Localize meta descriptions when the market pages serve different regions or currencies.

### LOW · identical_meta_description_across_market_variants

- Page: https://example.com/en-ca/products/serum
- Canonical: https://example.com/products/serum
- Source file: en-ca/products/serum.html
- Reason: Market variants in the same hreflang cluster share the same meta description. Pages: https://example.com/en-ca/products/serum, https://example.com/products/serum.
- Recommended review: Localize meta descriptions when the market pages serve different regions or currencies.

### LOW · identical_meta_description_across_market_variants

- Page: https://example.com/products/serum
- Canonical: https://example.com/products/serum
- Source file: products/serum.html
- Reason: Market variants in the same hreflang cluster share the same meta description. Pages: https://example.com/en-ca/products/serum, https://example.com/products/serum.
- Recommended review: Localize meta descriptions when the market pages serve different regions or currencies.
