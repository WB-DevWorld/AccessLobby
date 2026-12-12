<#ftl output_format="plainText">
<#import "accesslobby-app.ftl" as app>
<#assign appName = app.name(link)>
<@app.page title=msg("accesslobbyEmailChangeTitle") intro=msg("accesslobbyEmailChangeIntro", newEmail) button=msg("accesslobbyEmailChangeButton") link=link expiry=linkExpirationFormatter(linkExpiration) appName=appName />
