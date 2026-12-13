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
<#-- Colours come from the shared tokens (design/tokens.json). Mail apps ignore CSS variables,
     so the generated file gives plain values for inline styles and the dark-mode block. -->
<#import "accesslobby-tokens.ftl" as t>
<#macro darkStyle button>
<style>
@media (prefers-color-scheme: dark) {
  .al-page { background: ${t.dark["canvas"]} !important; color: ${t.dark["text"]} !important; }
  .al-card { background: ${t.dark["surface"]} !important; border-color: ${t.dark["border-strong"]} !important; }
<#if button>  .al-button { background: ${t.dark["action-primary"]} !important; color: ${t.dark["on-action-primary"]} !important; }
</#if>  .al-note { color: ${t.dark["text-muted"]} !important; border-color: ${t.dark["border-strong"]} !important; }
}
</style>
</#macro>
<#macro page title intro button link expiry appName>
<html lang="${locale.language}" dir="${(ltr)?then('ltr','rtl')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<@darkStyle button=true />
</head>
<body class="al-page" style="margin:0;padding:24px;background:${t.light["canvas"]};color:${t.light["text"]};font-family:${t.font};font-size:16px;line-height:1.5">
<div class="al-card" style="max-width:520px;margin:0 auto;padding:32px;background:${t.light["surface"]};border:1px solid ${t.light["border-strong"]};border-radius:16px">
<p style="margin:0 0 20px;font-size:28px;font-weight:bold;line-height:1.2;overflow-wrap:anywhere">${appName?has_content?then(appName, "AccessLobby")}</p>
<h1 style="margin:0 0 12px;font-size:20px">${title}</h1>
<p style="margin:0 0 12px">${intro}</p>
<p style="margin:0 0 24px;overflow-wrap:anywhere">${msg("accesslobbyAccount", user.email)}</p>
<p style="margin:0 0 24px"><a class="al-button" href="${link}" style="display:inline-block;padding:12px 24px;background:${t.light["action-primary"]};color:${t.light["on-action-primary"]};border-radius:10px;font-weight:bold;text-decoration:none">${button}</a></p>
<p style="margin:0 0 12px">${msg("accesslobbyExpiry", expiry)}</p>
<p style="margin:0 0 24px">${msg("accesslobbyIgnore")}</p>
<p class="al-note" style="margin:0;padding-top:16px;border-top:1px solid ${t.light["border-strong"]};color:${t.light["text-muted"]};font-size:14px"><#if appName?has_content>${msg("accesslobbyAppNote", appName)}<#else>${msg("accesslobbyPlainNote")}</#if></p>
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
<@darkStyle button=false />
</head>
<body class="al-page" style="margin:0;padding:24px;background:${t.light["canvas"]};color:${t.light["text"]};font-family:${t.font};font-size:16px;line-height:1.5">
<div class="al-card" style="max-width:520px;margin:0 auto;padding:32px;background:${t.light["surface"]};border:1px solid ${t.light["border-strong"]};border-radius:16px">
<p style="margin:0 0 20px;font-size:28px;font-weight:bold;line-height:1.2">AccessLobby</p>
<h1 style="margin:0 0 12px;font-size:20px">${title}</h1>
<p style="margin:0 0 24px">${intro}</p>
<p class="al-note" style="margin:0;padding-top:16px;border-top:1px solid ${t.light["border-strong"]};color:${t.light["text-muted"]};font-size:14px">${msg("accesslobbyPlainNote")}</p>
</div>
</body>
</html>
</#macro>
