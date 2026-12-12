<#ftl output_format="plainText">
<#import "accesslobby-app.ftl" as app>
<#assign appName = app.name(link)>
<#assign steps = app.actions(requiredActions)>
<#assign intro = appName?has_content?then(msg("accesslobbyActionsApp", appName, steps), msg("accesslobbyActionsPlain", steps))>
<@app.page title=msg("accesslobbyActionsTitle") intro=intro button=msg("accesslobbyActionsButton") link=link expiry=linkExpirationFormatter(linkExpiration) appName=appName />
