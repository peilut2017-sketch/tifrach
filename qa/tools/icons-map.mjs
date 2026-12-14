// Single source of truth for the site's icons.
//  * EMOJI_ICON  - emoji that may reach the screen -> Lucide icon name. index.html
//                  embeds this map (between the EMOJI-MAP markers) and converts every
//                  emoji it renders into an icon at run time (iconize()).
//  * EXTRA       - icons used by name in the markup/JS that are not reached through an
//                  emoji (the generator also picks up every `ic-NAME` it finds in index.html).
// Lucide 0.454 (ISC licence), taken from the lucide-static package.
export const EMOJI_ICON = {
  '✕':'x','❌':'x','✖':'x','✗':'x',
  '✓':'check','✔':'check','✅':'circle-check','☑':'square-check',
  '⚠':'triangle-alert','⭐':'star','★':'star','✡':'star','🌟':'star',
  '✏':'pencil','✍':'pencil','📝':'file-pen',
  '👥':'users','👪':'users','👨‍👦':'users','👤':'user',
  '💰':'wallet','💸':'banknote','💳':'credit-card','📋':'clipboard-list','🧾':'receipt',
  '📄':'file-text','📜':'scroll-text','📑':'files','🗑':'trash-2','🔗':'link',
  '📥':'download','📤':'upload','🎓':'graduation-cap','🎯':'target','🗺':'map','📦':'package',
  '🔍':'search','✉':'mail','📧':'mail','📩':'mail','📨':'mail','➕':'plus','✚':'plus',
  '⏳':'hourglass','📍':'map-pin','🖨':'printer','💬':'message-square','💾':'save',
  '📊':'chart-column','📈':'trending-up','📉':'trending-down','🏷':'tag','📅':'calendar','🗓':'calendar',
  '🔔':'bell','🔕':'bell-off','🔄':'refresh-cw','✨':'sparkles','🆕':'sparkles','🚀':'rocket',
  '🎉':'party-popper','☰':'menu','⏱':'timer','⏰':'alarm-clock','🕐':'clock','☎':'phone','📞':'phone',
  '⬇':'arrow-down','➤':'chevron-left','🔀':'shuffle','📂':'folder-open','🏘':'house','🏆':'trophy',
  '🥇':'medal','👁':'eye','🚫':'ban','☁':'cloud','📢':'megaphone','🔐':'lock','🔑':'key-round',
  '🧪':'flask-conical','💡':'lightbulb','⏸':'pause','🕯':'flame','🚪':'log-out','📐':'ruler',
  '💍':'heart','🔌':'plug','⚡':'zap','🗄':'archive','🧙':'wand-sparkles','🌐':'globe','⚙':'settings',
  '💪':'thumbs-up','🟢':'circle-dot','👋':'hand','📭':'inbox','🖥':'monitor','🎙':'mic','🤖':'bot',
  '🛂':'id-card','🩺':'heart-pulse','🎗':'ribbon',
};
// Old / alias names -> names that exist in lucide 0.454
export const ALIAS = {
  'home':'house','bar-chart-3':'chart-column','code-2':'code-xml','columns':'columns-2','file-edit':'file-pen',
  'upload-cloud':'cloud-upload','plus-circle':'circle-plus','check-square':'square-check','alert-triangle':'triangle-alert',
};
export const EXTRA = [
  'chevron-down','chevron-left','chevron-right','chevron-up','arrow-right','arrow-left','arrow-down','arrow-up',
  'file-check','award','layout-dashboard','house','wallet','users','coins','circle-plus','calendar-clock','layers','target','mail','settings',
  'printer','download','upload','trash-2','pencil','x','check','square','square-check','eye','search','plus','minus','phone','phone-call',
  'inbox','send','receipt','briefcase','map-pin','file-text','file-pen','list-checks','id-card','circle-check','triangle-alert','info',
  'loader','refresh-cw','copy','external-link','paperclip','file-up','mic','play','history','shield-check','pen-line','file-down','circle-alert',
  'hourglass','circle-x','calendar-days','mail-check','undo-2','rotate-ccw',
];
