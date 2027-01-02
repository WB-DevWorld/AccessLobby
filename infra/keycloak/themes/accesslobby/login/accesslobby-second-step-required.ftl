<#-- AccessLobby's compulsory second step (SIC-001): after 90 days or 200 sign-ins,
     whichever comes first, a person without one chooses how to add it. -->
<#import "template.ftl" as layout>
<#import "buttons.ftl" as buttons>
<@layout.registrationLayout; section>
    <#if section = "header">
        ${msg("accesslobbySecondStepTitle")}
    <#elseif section = "form">
        <div class="al-check-stack">
            <p id="al-second-step-intro" class="al-action-intro">${msg("accesslobbySecondStepIntro")}</p>
            <form id="al-second-step-app" action="${url.loginAction}" method="post">
                <input type="hidden" name="method" value="app">
                <@buttons.button id="al-second-step-app-button" label="accesslobbySecondStepApp"/>
            </form>
            <p class="al-action-intro">${msg("accesslobbySecondStepAppHint")}</p>
            <form id="al-second-step-key" action="${url.loginAction}" method="post">
                <input type="hidden" name="method" value="key">
                <@buttons.button id="al-second-step-key-button" label="accesslobbySecondStepKey" type="secondary"/>
            </form>
        </div>
    </#if>
</@layout.registrationLayout>
