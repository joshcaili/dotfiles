ObjC.import('AppKit');
var path = "/Users/jesh/.config/nvim/init.lua";
var url = $.NSURL.fileURLWithPath(path);
var apps = $.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL(url);
if (apps) {
  for (var i = 0; i < apps.count; i++) {
    var appUrl = apps.objectAtIndex(i);
    var appPath = appUrl.path.js;
    var appName = appPath.split('/').pop().replace('.app', '');
    console.log(appName + "|||" + appPath);
  }
}
