<#-- SSO-001: a company sign-in met an account that already exists. A choice, not an error, so the
     engine's message is shown as text. Connecting needs the account's own password on the next page. -->
<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        ${msg("confirmLinkIdpTitle")}
    <#elseif section = "form">
        <#if message?has_content><p class="al-action-intro">${kcSanitize(message.summary)?no_esc}</p></#if>
        <p class="al-action-intro">${msg("accesslobbyConnectCompany", idpDisplayName!"")}</p>
        <form id="kc-register-form" action="${url.loginAction}" method="post">
            <div class="${properties.kcFormGroupClass!}">
                <button type="submit" class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!} ${properties.kcButtonLargeClass!}" name="submitAction" id="linkAccount" value="linkAccount">${msg("confirmLinkIdpContinue", idpDisplayName!"")}</button>
            </div>
        </form>
        <p class="al-action-intro">${msg("accesslobbyConnectCompanyDecline")}</p>
    </#if>
</@layout.registrationLayout>
