/**
 * Google Ads AI Max control audit
 *
 * Read-only Google Ads Script. Run it in Preview first. It only reads campaign
 * and RSA data, then writes a review queue to the execution log.
 *
 * The Google Ads Scripts reporting surface does not expose every AI Max or
 * Final URL Expansion control consistently. Populate CONTROL_INVENTORY from a
 * reviewed settings export before relying on those checks.
 */

var CONFIG = {
  includeCampaignStatuses: ['ENABLED', 'PAUSED'],
  includeChannelTypes: ['SEARCH'],
  maxFindingsToLog: 100,
  asOfDate: '2026-09-02', // Use YYYY-MM-DD for reproducible migration checks.
};

// Use a campaign ID where possible. Values must be true, false, or null.
// A null value is treated as unknown and will not generate a control-based finding.
var CONTROL_INVENTORY = {
  // '1234567890': {
  //   aiMaxEnabled: false,
  //   finalUrlExpansionEnabled: false,
  //   textCustomizationEnabled: false,
  //   urlInclusionsPresent: false,
  //   automaticallyCreatedAssetsEnabled: true,
  //   campaignLevelBroadMatchEnabled: false,
  //   dynamicSearchAdsEnabled: false
  // }
};

var AUTO_UPGRADE_START = '2026-09-01';
var DSA_UPGRADE_START = '2027-02-01';

function main() {
  var campaigns = getCampaigns();
  var pinnedAssetsByCampaign = getPinnedRsaAssets();
  var findings = [];

  campaigns.forEach(function(campaign) {
    var controls = CONTROL_INVENTORY[campaign.id] || {};
    var pinned = pinnedAssetsByCampaign[campaign.id] || { count: 0, examples: [] };
    var finalUrlScopeOn = controls.finalUrlExpansionEnabled === true ||
      controls.urlInclusionsPresent === true;

    if (finalUrlScopeOn && pinned.count > 0) {
      findings.push(buildFinding(campaign, controls, pinned, 94, 'pinned_assets_ignored',
        'Pinned RSA assets exist while Final URL expansion or URL inclusions are enabled. Google documents that pinned assets are not respected when URL inclusions are in use.',
        'Decide whether to remove pinning, narrow URL rules, or keep this campaign out of AI Max until the copy and landing-page path agree.'));
    }

    if (controls.finalUrlExpansionEnabled === true && campaign.trackingUrlTemplate) {
      findings.push(buildFinding(campaign, controls, pinned, 84, 'tracking_template_review',
        'Final URL expansion is enabled and the campaign has a tracking template. Google warns that incompatible templates can send dynamic landing pages to a 404.',
        'Confirm that the template preserves the landing page URL, then preview a representative landing page before widening URL control.'));
    }

    if (controls.finalUrlExpansionEnabled === true && controls.textCustomizationEnabled === false) {
      findings.push(buildFinding(campaign, controls, pinned, 76, 'final_url_expansion_without_text_customization',
        'The reviewed inventory marks Final URL expansion on while text customization is off. Google says disabling text customization also disables Final URL expansion.',
        'Recheck the campaign settings or refresh the reviewed inventory. This state should not remain live.'));
    }

    if (CONFIG.asOfDate >= AUTO_UPGRADE_START && controls.aiMaxEnabled !== true) {
      if (controls.automaticallyCreatedAssetsEnabled === true) {
        findings.push(buildFinding(campaign, controls, pinned, 74, 'aca_auto_upgrade_exposure',
          'The reviewed inventory shows legacy Automatically Created Assets. Google announced an AI Max auto-upgrade path beginning in September 2026.',
          'Review URL scope, copy, exclusions, and reporting expectations before migration.'));
      }
      if (controls.campaignLevelBroadMatchEnabled === true) {
        findings.push(buildFinding(campaign, controls, pinned, 71, 'broad_match_auto_upgrade_exposure',
          'The reviewed inventory shows campaign-level broad match. Google announced an AI Max auto-upgrade path beginning in September 2026.',
          'Review matching, URL scope, and reporting expectations before migration.'));
      }
    }

    if (controls.dynamicSearchAdsEnabled === true && controls.aiMaxEnabled !== true) {
      findings.push(buildFinding(campaign, controls, pinned, 63, 'dsa_future_upgrade_notice',
        'The reviewed inventory shows Dynamic Search Ads. Google announced AI Max upgrades for DSAs beginning in February 2027.',
        'Capture URL rules, exclusions, and copy dependencies before the DSA migration window opens.'));
    }
  });

  findings.sort(function(a, b) {
    return b.score - a.score || a.campaign.localeCompare(b.campaign) || a.issueType.localeCompare(b.issueType);
  });
  logReport(campaigns.length, findings);
}

function getCampaigns() {
  var statuses = quoteList(CONFIG.includeCampaignStatuses);
  var channelTypes = quoteList(CONFIG.includeChannelTypes);
  var query = [
    'SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.tracking_url_template',
    'FROM campaign',
    'WHERE campaign.status IN (' + statuses + ')',
    'AND campaign.advertising_channel_type IN (' + channelTypes + ')'
  ].join(' ');
  var rows = AdsApp.search(query);
  var campaigns = [];
  for (var row of rows) {
    campaigns.push({
      id: String(row.campaign.id),
      name: row.campaign.name,
      status: row.campaign.status,
      channelType: row.campaign.advertisingChannelType,
      trackingUrlTemplate: row.campaign.trackingUrlTemplate || ''
    });
  }
  return campaigns;
}

function getPinnedRsaAssets() {
  var query = [
    'SELECT campaign.id, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions',
    'FROM ad_group_ad',
    "WHERE ad_group_ad.status IN ('ENABLED', 'PAUSED')",
    "AND ad_group_ad.ad.type = 'RESPONSIVE_SEARCH_AD'"
  ].join(' ');
  var rows = AdsApp.search(query);
  var result = {};
  for (var row of rows) {
    var campaignId = String(row.campaign.id);
    var assets = row.adGroupAd.ad.responsiveSearchAd.headlines.concat(
      row.adGroupAd.ad.responsiveSearchAd.descriptions
    );
    assets.forEach(function(asset) {
      if (!asset.pinnedField || asset.pinnedField === 'UNSPECIFIED') {
        return;
      }
      if (!result[campaignId]) {
        result[campaignId] = { count: 0, examples: [] };
      }
      result[campaignId].count += 1;
      if (result[campaignId].examples.length < 3) {
        result[campaignId].examples.push(asset.text || asset.pinnedField);
      }
    });
  }
  return result;
}

function buildFinding(campaign, controls, pinned, score, issueType, reason, recommendedReview) {
  return {
    priority: score >= 80 ? 'high' : score >= 60 ? 'medium' : 'low',
    score: score,
    issueType: issueType,
    campaign: campaign.name,
    campaignId: campaign.id,
    reason: reason,
    recommendedReview: recommendedReview,
    trackingUrlTemplatePresent: Boolean(campaign.trackingUrlTemplate),
    pinnedAssetCount: pinned.count,
    pinnedExamples: pinned.examples.join('; '),
    controls: controls
  };
}

function logReport(campaignCount, findings) {
  Logger.log('Google Ads AI Max control audit (read-only)');
  Logger.log('Scanned ' + campaignCount + ' campaigns. Surfaced ' + findings.length + ' findings.');
  Logger.log('No campaign, ad, label, budget, or account setting was changed.');
  if (!findings.length) {
    Logger.log('No findings. Confirm CONTROL_INVENTORY is populated before treating this as a clean audit.');
    return;
  }
  findings.slice(0, CONFIG.maxFindingsToLog).forEach(function(finding) {
    Logger.log(JSON.stringify(finding));
  });
  if (findings.length > CONFIG.maxFindingsToLog) {
    Logger.log('Omitted ' + (findings.length - CONFIG.maxFindingsToLog) + ' lower-ranked findings. Increase maxFindingsToLog to see them.');
  }
}

function quoteList(values) {
  return values.map(function(value) { return "'" + value + "'"; }).join(', ');
}
