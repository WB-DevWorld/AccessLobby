<#--
  Derived from Keycloak 26.8.4 theme/keycloak.v2/login/register-commons.ftl.
  SPDX-License-Identifier: Apache-2.0
  Upstream: https://github.com/keycloak/keycloak/blob/26.8.4/themes/src/main/resources/theme/keycloak.v2/login/register-commons.ftl
  Shown only when the registration flow's "Terms and conditions" step is REQUIRED
  (reconcile-realm.sh, IAM_TERMS_ACCEPTANCE_REQUIRED). The engine refuses a
  registration without termsAccepted. The text links to the website's stable
  legal addresses instead of a fixed message.
-->
<#macro termsAcceptance>
    <#if termsAcceptanceRequired??>
        <#assign alWeb = (properties.appLogoOrigin!"")?remove_ending("/")>
        <div class="form-group">
            <div class="${properties.kcLabelWrapperClass!}">
                <input type="checkbox" id="termsAccepted" name="termsAccepted" class="${properties.kcCheckboxInputClass!}"
                       aria-invalid="<#if messagesPerField.existsError('termsAccepted')>true</#if>"
                       <#if messagesPerField.existsError('termsAccepted')>aria-describedby="input-error-terms-accepted"</#if>
                />
                <label for="termsAccepted" class="${properties.kcLabelClass!}">
                    <#if alWeb?has_content>${msg("accesslobbyAcceptTermsBefore")} <a href="${alWeb}/legal/terms" target="_blank" rel="noopener">${msg("accesslobbyTermsLink")}</a> ${msg("accesslobbyAcceptTermsMiddle")} <a href="${alWeb}/legal/privacy" target="_blank" rel="noopener">${msg("accesslobbyPrivacyLink")}</a><#else>${msg("accesslobbyAcceptTermsPlain")}</#if>
                </label>
            </div>
            <#if messagesPerField.existsError('termsAccepted')>
                <div class="${properties.kcLabelWrapperClass!}">
                    <span id="input-error-terms-accepted" class="${properties.kcInputErrorMessageClass!}" aria-live="polite">
                        ${kcSanitize(messagesPerField.get('termsAccepted'))?no_esc}
                    </span>
                </div>
            </#if>
        </div>
    </#if>
</#macro>
