<#--
  Derived from Keycloak 26.8.4 theme/base/login/info.ftl.
  SPDX-License-Identifier: Apache-2.0
  Upstream: https://github.com/keycloak/keycloak/blob/26.8.4/themes/src/main/resources/theme/base/login/info.ftl
  The page an action email opens first ("Perform the following action(s)") and the
  confirmations after a step. Steps are a plain list and the way on is one primary
  button. Keycloak's own account console is not a destination: without an app to
  return to, the button goes to the AccessLobby website (appLogoOrigin, ADR 030).
-->
<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        <#if messageHeader??>
            ${kcSanitize(msg("${messageHeader}"))?no_esc}
        <#elseif requiredActions?? && actionUri?has_content>
            ${msg("accesslobbyActionsHeader")}
        <#else>
            ${message.summary}
        </#if>
    <#elseif section = "form">
    <div id="kc-info-message">
        <p class="instruction">${message.summary}</p>
        <#if requiredActions??>
            <ul id="al-required-actions">
                <#list requiredActions as reqActionItem><li>${kcSanitize(msg("requiredAction.${reqActionItem}"))?no_esc}</li></#list>
            </ul>
        </#if>
        <#assign alWeb = (properties.appLogoOrigin!"")?remove_ending("/")>
        <#-- skipLink means the engine knows no app to return to, for example after sign-out: the website still is a way on. -->
        <#if skipLink??>
            <#if alWeb?has_content>
                <p class="al-next-step"><a id="al-info-home" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${alWeb}/">${msg("accesslobbyErrorHomeLink")}</a></p>
            </#if>
        <#else>
            <#assign alClientHome = (client?? && (client.baseUrl)?has_content && !["account", "account-console"]?seq_contains(client.clientId))>
            <#if pageRedirectUri?has_content>
                <p class="al-next-step"><a id="backToApplication" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${pageRedirectUri}">${msg("backToApplication")}</a></p>
            <#elseif actionUri?has_content>
                <p class="al-next-step"><a id="al-proceed" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${actionUri}">${msg("proceedWithAction")}</a></p>
            <#elseif alClientHome>
                <p class="al-next-step"><a id="backToApplication" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${client.baseUrl}">${msg("backToApplication")}</a></p>
            <#elseif alWeb?has_content>
                <p class="al-next-step"><a id="al-info-home" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${alWeb}/">${msg("accesslobbyErrorHomeLink")}</a></p>
            </#if>
        </#if>
    </div>
    </#if>
</@layout.registrationLayout>
