<#--
  Derived from Keycloak 26.8.4 theme/keycloak.v2/login/webauthn-register.ftl.
  SPDX-License-Identifier: Apache-2.0
  Upstream: https://github.com/keycloak/keycloak/blob/26.8.4/themes/src/main/resources/theme/keycloak.v2/login/webauthn-register.ftl
  AccessLobby change: the engine uses one page for passkeys and security keys. A
  passkey policy requires a discoverable credential, so that value names the page,
  its explanation, its button and the suggested label (ADR 035, SIM-001).
-->
<#import "template.ftl" as layout>
<#import "password-commons.ftl" as passwordCommons>
<#import "buttons.ftl" as buttons>

<#-- One page serves passkeys (a first step, discoverable) and security keys (a second step). -->
<#assign isPasskey = (residentKey!"")?lower_case == "required">
<@layout.registrationLayout; section>
    <#if section = "title">
        title
    <#elseif section = "header">
        <#if isPasskey>${msg("webauthn-registration-title")}<#else>${msg("securityKeyRegistrationTitle")}</#if>
    <#elseif section = "form">
    <div class="${properties.kcFormClass!}">
        <p id="kc-webauthn-register-intro" class="al-action-intro"><#if isPasskey>${msg("passkeyRegistrationIntro")}<#else>${msg("securityKeyRegistrationIntro")}</#if></p>
        <form id="register" action="${url.loginAction}" method="post" >
            <div class="${properties.kcFormGroupClass!}">
                <input type="hidden" id="clientDataJSON" name="clientDataJSON"/>
                <input type="hidden" id="attestationObject" name="attestationObject"/>
                <input type="hidden" id="publicKeyCredentialId" name="publicKeyCredentialId"/>
                <input type="hidden" id="authenticatorLabel" name="authenticatorLabel"/>
                <input type="hidden" id="transports" name="transports"/>
                <input type="hidden" id="authenticatorAttachment" name="authenticatorAttachment"/>
                <input type="hidden" id="error" name="error"/>
                <@passwordCommons.logoutOtherSessions/>
            </div>
        </form>

        <script type="module">
            <#outputformat "JavaScript">
            import { registerByWebAuthn } from "${url.resourcesPath}/js/webauthnRegister.js";
            const registerButton = document.getElementById('registerWebAuthn');
            registerButton.addEventListener("click", function() {
                const input = {
                    challenge : ${challenge?c},
                    userid : ${userid?c},
                    username : ${username?c},
                    signatureAlgorithms : [<#list signatureAlgorithms as sigAlg>${sigAlg?c},</#list>],
                    rpEntityName : ${rpEntityName?c},
                    rpId : ${rpId?c},
                    attestationConveyancePreference : ${attestationConveyancePreference?c},
                    authenticatorAttachment : ${authenticatorAttachment?c},
                    requireResidentKey : ${requireResidentKey?c},
                    residentKey : ${residentKey?c},
                    userVerificationRequirement : ${userVerificationRequirement?c},
                    createTimeout : ${createTimeout?c},
                    excludeCredentialIds : ${excludeCredentialIds?c},
                    initLabel : <#if isPasskey>${msg("webauthn-registration-init-label")?c}<#else>${msg("securityKeyRegistrationInitLabel")?c}</#if>,
                    initLabelPrompt : <#if isPasskey>${msg("webauthn-registration-init-label-prompt")?c}<#else>${msg("securityKeyRegistrationInitLabelPrompt")?c}</#if>,
                    errmsg : ${msg("webauthn-unsupported-browser-text")?c}
                };
                registerByWebAuthn(input);
            },  { once: true });
            </#outputformat>
        </script>

            <@buttons.actionGroup horizontal=true>
                <@buttons.button id="registerWebAuthn" label=isPasskey?then("doRegisterSecurityKey", "doRegisterHardwareSecurityKey")/>
                <#if !isSetRetry?has_content && isAppInitiatedAction?has_content>
                    <form class="${properties.kcFormClass!}" action="${url.loginAction}"
                          id="kc-webauthn-settings-form" method="post">
                        <@buttons.button id="cancelWebAuthnAIA" name="cancel-aia" label="doCancel" type="secondary"/>
                    </form>
                </#if>
            </@buttons.actionGroup>
    </div>
    </#if>
</@layout.registrationLayout>
