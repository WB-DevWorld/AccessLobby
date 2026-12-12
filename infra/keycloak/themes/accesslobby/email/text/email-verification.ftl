<#ftl output_format="plainText">
<#import "accesslobby-app.ftl" as app>
<#assign appName = app.name(link)>
<#assign intro = appName?has_content?then(msg("accesslobbyVerifyApp", appName), msg("accesslobbyVerifyPlain"))>
<@app.page title=msg("accesslobbyVerifyTitle") intro=intro button=msg("accesslobbyVerifyButton") link=link expiry=linkExpirationFormatter(linkExpiration) appName=appName />
