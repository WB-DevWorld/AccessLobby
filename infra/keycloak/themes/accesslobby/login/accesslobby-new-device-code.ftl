<#-- AccessLobby's email code on a new browser (SIC-001). An extra check for people
     without two-step sign-in; not a second step. -->
<#import "template.ftl" as layout>
<#import "field.ftl" as field>
<#import "buttons.ftl" as buttons>
<@layout.registrationLayout displayMessage=true; section>
    <#if section = "header">
        ${msg("accesslobbyDeviceCodeTitle")}
    <#elseif section = "form">
        <div class="al-check-stack">
            <p id="al-device-code-intro" class="al-action-intro">${msg("accesslobbyDeviceCodeIntro", deviceCodeEmail!"")}</p>
            <form id="al-device-code-form" class="${properties.kcFormClass!}" onsubmit="this.querySelector('[type=submit]').disabled = true; return true;" action="${url.loginAction}" method="post">
                <@field.input name="code" label=msg("accesslobbyDeviceCodeLabel") autocomplete="one-time-code" autofocus=true />
                <@buttons.actionGroup>
                    <@buttons.button id="al-device-code-submit" label="accesslobbyDeviceCodeContinue"/>
                </@buttons.actionGroup>
            </form>
            <form id="al-device-code-resend" action="${url.loginAction}" method="post">
                <input type="hidden" name="resend" value="1">
                <@buttons.button id="al-device-code-resend-button" label="accesslobbyDeviceCodeResend" type="secondary"/>
            </form>
            <p class="al-action-intro">${msg("accesslobbyDeviceCodeWhy")}</p>
        </div>
    </#if>
</@layout.registrationLayout>
