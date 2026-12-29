'use strict';
// PSK Reporter in a window of its own.
Psk.mount($('#view'), true);
window.relay.on((kind, data) => Psk.event(kind, data));
Promise.all([500, 600].map((w) => document.fonts.load(`${w} 13px "Barlow Semi Condensed"`))).then(Psk.paint);
