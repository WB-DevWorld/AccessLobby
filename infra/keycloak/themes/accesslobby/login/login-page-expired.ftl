<#--
  Derived from Keycloak 26.8.4 theme/base/login/login-page-expired.ftl.
  SPDX-License-Identifier: Apache-2.0
  Upstream: https://github.com/keycloak/keycloak/blob/26.8.4/themes/src/main/resources/theme/base/login/login-page-expired.ftl
  Same two links, as buttons that say what they do instead of two "Click here" links.
-->
<#import "template.ftl" as layout>
<@layout.registrationLayout; section>
    <#if section = "header">
        ${msg("pageExpiredTitle")}
    <#elseif section = "form">
        <div id="al-page-expired">
            <p id="instruction1" class="instruction">${msg("accesslobbyPageExpired")}</p>
            <p class="al-next-step"><a id="loginContinueLink" class="${properties.kcButtonClass} ${properties.kcButtonPrimaryClass}" href="${url.loginAction}">${msg("pageExpiredMsg2")}</a></p>
            <p class="al-next-step"><a id="loginRestartLink" class="${properties.kcButtonClass} pf-m-secondary" href="${url.loginRestartFlowUrl}">${msg("pageExpiredMsg1")}</a></p>
        </div>
    </#if>
</@layout.registrationLayout>
