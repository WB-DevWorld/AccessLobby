<#ftl output_format="plainText">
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
${appName?has_content?then(appName, "AccessLobby")}

${title}

${intro}
${msg("accesslobbyAccount", user.email)}

${button}:
${link}

${msg("accesslobbyExpiry", expiry)}
${msg("accesslobbyIgnore")}

<#if appName?has_content>${msg("accesslobbyAppNote", appName)}<#else>${msg("accesslobbyPlainNote")}</#if>
</#macro>
<#macro notice title intro>
AccessLobby

${title}

${intro}

${msg("accesslobbyPlainNote")}
</#macro>
