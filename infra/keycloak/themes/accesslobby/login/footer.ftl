<#--
  Overrides Keycloak 26.8.4 theme/base/login/footer.ftl, whose macro is empty.
  SPDX-License-Identifier: Apache-2.0
  Links to the AccessLobby website's stable legal addresses. The website sends
  /legal/terms and /legal/privacy on to the pages an operator saved at
  /admin/legal (LEG-001), so this theme never needs the hosted URLs. The origin is
  the reviewed appLogoOrigin property (ADR 030); without it no link is shown.
-->
<#macro content>
<#assign alWeb = (properties.appLogoOrigin!"")?remove_ending("/")>
<#if alWeb?has_content>
    <nav id="al-legal-links" aria-label="${msg("accesslobbyLegalLabel")}">
        <a href="${alWeb}/legal/terms">${msg("accesslobbyTermsLink")}</a>
        <a href="${alWeb}/legal/privacy">${msg("accesslobbyPrivacyLink")}</a>
    </nav>
</#if>
</#macro>
