<#--
  Derived from Keycloak26.8.4 theme/keycloak.v2/login/register.ftl.
  SPDX-License-Identifier: Apache-2.0
  Upstream: https://github.com/keycloak/keycloak/blob/26.8.4/themes/src/main/resources/theme/keycloak.v2/login/register.ftl
  Changes: the password validators follow the password-field condition, and the marked short sign-up block.
-->
<#import "template.ftl" as layout>
<#import "field.ftl" as field>
<#import "user-profile-commons.ftl" as userProfileCommons>
<#import "register-commons.ftl" as registerCommons>
<#import "password-validation.ftl" as validator>
<@layout.registrationLayout displayMessage=messagesPerField.exists('global') displayRequiredFields=true; section>
<!-- template: register.ftl -->

    <#if section = "header">
        <#if messageHeader??>
            ${msg(messageHeader)}
        <#else>
            ${msg("registerTitle")}
        </#if>
    <#elseif section = "form">
        <form id="kc-register-form" class="${properties.kcFormClass!}" action="${url.registrationAction}" method="post" novalidate="novalidate">
            <#-- accesslobby-short-sign-up:start: email, password and one name (REG-002). A second name field shows only if the realm requires it. -->
            <#list profile.attributes as attribute>
                <#if attribute.name != 'lastName' || attribute.required>
                    <@field.group name=attribute.name label=(attribute.name == 'firstName')?then(msg("accesslobbyYourName"), advancedMsg(attribute.displayName!'')) error=messagesPerField.get('${attribute.name}') required=attribute.required>
                        <div class="${properties.kcInputWrapperClass!}"><@userProfileCommons.inputFieldByType attribute=attribute/></div>
                    </@field.group>
                </#if>
                <#if passwordRequired?? && (attribute.name == 'username' || (attribute.name == 'email' && realm.registrationEmailAsUsername))>
                    <@field.password name="password" required=true label=msg("password") autocomplete="new-password">
                        <#if (passwordPolicies.length!-1) gt 0>
                            <div class="${properties.kcInputHelperTextItemClass!}"><span class="${properties.kcInputHelperTextItemTextClass!}" id="al-password-rule"
                                data-minimum="${passwordPolicies.length?c}" data-enough="${msg("accesslobbyPasswordEnough")}">${msg("accesslobbyPasswordRule", passwordPolicies.length?c)}</span></div>
                        </#if>
                    </@field.password>
                    <div id="al-password-confirm"><@field.password name="password-confirm" required=true label=msg("passwordConfirm") autocomplete="new-password" /></div>
                </#if>
            </#list>
            <script src="${url.resourcesPath}/js/accesslobby-register.js?v=f2dd0ed0d0e2" defer></script>
            <#-- accesslobby-short-sign-up:end -->

            <@registerCommons.termsAcceptance/>

            <#if recaptchaRequired?? && (recaptchaVisible!false)>
                <div class="form-group">
                    <div class="${properties.kcInputWrapperClass!}">
                        <div class="g-recaptcha" data-size="compact" data-sitekey="${recaptchaSiteKey}" data-action="${recaptchaAction}"></div>
                    </div>
                </div>
            </#if>

            <#if recaptchaRequired?? && !(recaptchaVisible!false)>
                <script>
                    function onSubmitRecaptcha(token) {
                        document.getElementById("kc-register-form").requestSubmit();
                    }
                </script>
                <div id="kc-form-buttons" class="${properties.kcFormButtonsClass!}">
                    <button class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!} ${properties.kcButtonLargeClass!} g-recaptcha"
                            data-sitekey="${recaptchaSiteKey}" data-callback="onSubmitRecaptcha" data-action="${recaptchaAction}" type="submit" id="kc-submit">
                        ${msg("doRegister")}
                    </button>
                </div>
            <#else>
                <div id="kc-form-buttons" class="${properties.kcFormButtonsClass!}">
                    <input class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!} ${properties.kcButtonLargeClass!}" type="submit" value="${msg("doRegister")}"/>
                </div>
            </#if>

            <div class="${properties.kcFormGroupClass!} pf-v5-c-login__main-footer-band">
                <div id="kc-form-options" class="${properties.kcFormOptionsClass!} pf-v5-c-login__main-footer-band-item">
                    <div class="${properties.kcFormOptionsWrapperClass!}">
                        <span><a href="${url.loginUrl}">${msg("backToLogin")}</a></span>
                    </div>
                </div>
            </div>

        </form>

        <#if passwordRequired??>
            <@validator.templates/>
            <@validator.script field="password"/>
        </#if>
    </#if>
</@layout.registrationLayout>
