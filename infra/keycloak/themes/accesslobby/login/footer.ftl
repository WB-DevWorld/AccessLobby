<#--
  Overrides Keycloak 26.8.4 theme/base/login/footer.ftl, whose macro is empty.
  SPDX-License-Identifier: Apache-2.0
  Links to the AccessLobby website's help page, so every refusal here has a real next
  step, and to its stable legal addresses. The website sends
  /legal/terms and /legal/privacy on to the pages an operator saved at
  /admin/legal (LEG-001), so this theme never needs the hosted URLs. The origin is
  the reviewed appLogoOrigin property (ADR 030); without it no link is shown.
  Coming from another app, Help opens that app's help page (DEV-004), which also
  shows the support contact its managers set.
-->
<#macro content>
<#assign alWeb = (properties.appLogoOrigin!"")?remove_ending("/")>
<#assign alHelp = "/help">
<#if client?? && client.clientId?matches("[a-z0-9_-]{1,80}") && !["accesslobby-web", "accesslobby-api", "account", "account-console", "security-admin-console"]?seq_contains(client.clientId)>
  <#assign alHelp = "/help/app/" + client.clientId>
</#if>
<#if alWeb?has_content>
    <nav id="al-legal-links" aria-label="${msg("accesslobbyLegalLabel")}">
        <a href="${alWeb}${alHelp}">${msg("accesslobbyHelpLink")}</a>
        <a href="${alWeb}/legal/terms">${msg("accesslobbyTermsLink")}</a>
        <a href="${alWeb}/legal/privacy">${msg("accesslobbyPrivacyLink")}</a>
    </nav>
</#if>
</#macro>
