<#ftl output_format="plainText">
<#import "accesslobby-app.ftl" as app>
<@app.notice title=msg("accesslobbyDeviceCodeMailTitle") intro=msg("accesslobbyDeviceCodeMailIntro", code, minutes) />
