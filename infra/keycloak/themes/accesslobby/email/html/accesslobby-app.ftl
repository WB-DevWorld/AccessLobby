<#-- The engine does not pass the app to email templates. Its own link carries the
     client ID, and reconcile-realm.sh stores each reviewed app name in the realm
     under this key. An unknown app returns an empty string (ADR 029). -->
<#function name link>
  <#list link?matches(r"[?&]client_id=([A-Za-z0-9._-]+)") as found>
    <#local key = "accesslobbyApp." + found?groups[1]>
    <#local value = msg(key)>
    <#if value != key><#return value></#if>
  </#list>
  <#return "">
</#function>
<#function actions requiredActions>
  <#local names = []>
  <#list requiredActions as action><#local names = names + [msg("requiredAction.${action}")]></#list>
  <#return names?join(", ")>
</#function>
<#macro page title intro button link expiry appName>
<html lang="${locale.language}" dir="${(ltr)?then('ltr','rtl')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>
@media (prefers-color-scheme: dark) {
  .al-page { background: #071425 !important; color: #f4f7ff !important; }
  .al-card { background: #0c1b31 !important; border-color: #294465 !important; }
  .al-button { background: #6f9dff !important; color: #061526 !important; }
  .al-note { color: #b4c1d9 !important; border-color: #294465 !important; }
}
</style>
</head>
<body class="al-page" style="margin:0;padding:24px;background:#f2f6fc;color:#0b1733;font-family:'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5">
<div class="al-card" style="max-width:520px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #cddbf2;border-radius:16px">
<p style="margin:0 0 20px;font-size:28px;font-weight:bold;line-height:1.2;overflow-wrap:anywhere">${appName?has_content?then(appName, "AccessLobby")}</p>
<h1 style="margin:0 0 12px;font-size:20px">${title}</h1>
<p style="margin:0 0 12px">${intro}</p>
<p style="margin:0 0 24px;overflow-wrap:anywhere">${msg("accesslobbyAccount", user.email)}</p>
<p style="margin:0 0 24px"><a class="al-button" href="${link}" style="display:inline-block;padding:12px 24px;background:#1558d6;color:#ffffff;border-radius:10px;font-weight:bold;text-decoration:none">${button}</a></p>
<p style="margin:0 0 12px">${msg("accesslobbyExpiry", expiry)}</p>
<p style="margin:0 0 24px">${msg("accesslobbyIgnore")}</p>
<p class="al-note" style="margin:0;padding-top:16px;border-top:1px solid #cddbf2;color:#5c6d8b;font-size:14px"><#if appName?has_content>${msg("accesslobbyAppNote", appName)}<#else>${msg("accesslobbyPlainNote")}</#if></p>
</div>
</body>
</html>
</#macro>
<#macro notice title intro>
<html lang="${locale.language}" dir="${(ltr)?then('ltr','rtl')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>
@media (prefers-color-scheme: dark) {
  .al-page { background: #071425 !important; color: #f4f7ff !important; }
  .al-card { background: #0c1b31 !important; border-color: #294465 !important; }
  .al-note { color: #b4c1d9 !important; border-color: #294465 !important; }
}
</style>
</head>
<body class="al-page" style="margin:0;padding:24px;background:#f2f6fc;color:#0b1733;font-family:'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5">
<div class="al-card" style="max-width:520px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #cddbf2;border-radius:16px">
<p style="margin:0 0 20px;font-size:28px;font-weight:bold;line-height:1.2">AccessLobby</p>
<h1 style="margin:0 0 12px;font-size:20px">${title}</h1>
<p style="margin:0 0 24px">${intro}</p>
<p class="al-note" style="margin:0;padding-top:16px;border-top:1px solid #cddbf2;color:#5c6d8b;font-size:14px">${msg("accesslobbyPlainNote")}</p>
</div>
</body>
</html>
</#macro>
