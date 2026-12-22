<#--
  Derived from Keycloak 26.8.4 theme/base/login/error.ftl.
  SPDX-License-Identifier: Apache-2.0
  Upstream: https://github.com/keycloak/keycloak/blob/26.8.4/themes/src/main/resources/theme/base/login/error.ftl
  Every error page offers a next step. Without an app to return to (for example an
  expired or invalid email link), it links to the AccessLobby website's home page,
  the reviewed appLogoOrigin property (ADR 030), where the person can sign in again.
-->
<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        ${kcSanitize(msg("errorTitle"))?no_esc}
    <#elseif section = "form">
        <div id="kc-error-message">
            <p class="instruction">${kcSanitize(message.summary)?no_esc}</p>
            <#if traceId??>
                <p class="instruction" id="traceId">${msg("traceIdSupportMessage", traceId)}</p>
            </#if>
            <#assign alWeb = (properties.appLogoOrigin!"")?remove_ending("/")>
            <#-- skipLink means the engine knows no app to return to, for example after sign-out: the website still is a way on. -->
            <#if skipLink??>
                <#if alWeb?has_content>
                    <p class="al-next-step"><a id="al-error-home" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${alWeb}/">${msg("accesslobbyErrorHomeLink")}</a></p>
                </#if>
            <#else>
                <#if client?? && client.baseUrl?has_content>
                    <p class="al-next-step"><a id="backToApplication" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${client.baseUrl}">${msg("backToApplication")}</a></p>
                <#elseif alWeb?has_content>
                    <p class="al-next-step"><a id="al-error-home" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${alWeb}/">${msg("accesslobbyErrorHomeLink")}</a></p>
                </#if>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
