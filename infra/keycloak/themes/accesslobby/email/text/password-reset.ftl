<#ftl output_format="plainText">
<#import "accesslobby-app.ftl" as app>
<#assign appName = app.name(link)>
<#assign intro = appName?has_content?then(msg("accesslobbyResetApp", appName), msg("accesslobbyResetPlain"))>
<@app.page title=msg("accesslobbyResetTitle") intro=intro button=msg("accesslobbyResetButton") link=link expiry=linkExpirationFormatter(linkExpiration) appName=appName />
