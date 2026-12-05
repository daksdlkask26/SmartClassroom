#pragma once

// FILE SINH TỰ ĐỘNG, KHÔNG SỬA TAY. Nguồn: design/prototypes/portal-wifi.head.html
// Sinh lại: node firmware/script/make-portal-header.cjs
// CSS và JavaScript chèn vào <head> của trang WiFiManager (ID 10).
#include <Arduino.h>

namespace portal_page {

const char kHead[] PROGMEM = R"PORTAL(<style>
body{margin:0;background:#fff;color:#0b0b0c;font-family:system-ui,sans-serif;text-align:left}
.wrap{display:block;min-width:0;max-width:430px;margin:0 auto;padding:0 0 24px}
.sc,.sc div,.sc form,.sc label,.sc p,.sc h1,.sc h2,.sc ol{margin:0;padding:0;box-sizing:border-box;font-size:inherit}
.sc button,.sc input{margin:0;font:inherit;box-sizing:border-box;border-radius:0;width:auto;line-height:1.3}
.sc [hidden]{display:none!important}
.sc .top{background:#0b0b0c;color:#f4f4f1;padding:18px 16px}
.sc .brand{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;letter-spacing:.04em}
.sc .cells{display:flex;gap:2px}.sc .cells i{width:5px;height:11px;background:currentColor}
.sc .top h1{font-size:19px;margin-top:10px}
.sc .top p{font-size:13px;line-height:1.45;color:#a5a5ab;margin-top:6px}
.sc .body{padding:14px 16px}
.sc .steps{display:flex;gap:6px;margin-bottom:16px}
.sc .step{flex:1;border-top:3px solid #d6d6d1;padding-top:5px;font-size:11px;color:#55555a}
.sc .step.done{border-color:#26944f;color:#1f7a42}.sc .step.now{border-color:#0b0b0c;color:#0b0b0c;font-weight:700}
.sc h2{font-size:15px;margin-bottom:10px}
.sc .net{display:flex;align-items:center;gap:10px;width:100%;min-height:48px;padding:0 12px;background:#fff;color:#0b0b0c;border:1px solid #8a8a90;border-top-width:0;font-size:15px;text-align:left;cursor:pointer}
.sc .net:first-child{border-top-width:1px}
.sc .name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sc .bars{display:flex;align-items:flex-end;gap:2px;height:14px;flex:none}
.sc .bars i{width:3px;background:#c9c9c4}.sc .bars i.on{background:#0b0b0c}
.sc .tag{display:flex;font-size:12px;color:#55555a}
.sc .note{font-size:12px;line-height:1.5;color:#55555a;margin-top:8px}
.sc .row{display:flex;gap:8px;margin-top:12px}
.sc .btn{min-height:44px;padding:0 14px;border:1px solid #0b0b0c;background:#fff;color:#0b0b0c;font-size:14px;font-weight:700;cursor:pointer}
.sc .btn.main{width:100%;background:#0b0b0c;color:#fff;margin-top:14px}
.sc .picked{display:flex;align-items:center;gap:10px;border:1px solid #0b0b0c;padding:8px 12px}
.sc .picked small{display:block;font-size:11px;color:#55555a}
.sc .link{margin-left:auto;border:0;background:none;color:#0b0b0c;font-weight:700;font-size:13px;min-height:36px;cursor:pointer}
.sc .label{display:block;font-size:13px;margin:14px 0 6px}
.sc .field{display:flex;border:2px solid #0b0b0c}
.sc .field input{flex:1;min-width:0;border:0;padding:0 12px;height:44px;font-size:16px;outline:0}
.sc .field:focus-within{box-shadow:0 0 0 3px #d6d6d1}
.sc .bad{color:#c2300f;font-size:13px;margin-top:8px}
.sc .wait{border:1px solid #d6d6d1;padding:12px;margin-top:12px}
.sc .blocks{display:flex;gap:4px;margin-bottom:8px}
.sc .blocks i{flex:1;height:7px;background:#d6d6d1;animation:on 1.6s steps(1) infinite}
@keyframes on{0%,60%{background:#0b0b0c}}
.sc .error{background:#0b0b0c;color:#f4f4f1;border-bottom:2px solid #ff6a45;padding:12px;margin-bottom:14px;font-size:13px;line-height:1.5}
.sc .error b{display:block;color:#ff6a45;font-size:15px;margin-bottom:2px}
.sc .ok{border:2px solid #26944f;padding:14px;font-size:13px;line-height:1.5}
.sc .ok .tick{width:30px;height:30px;background:#26944f;color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;margin-bottom:10px}
.sc .ok b{display:block;font-size:16px;margin-bottom:8px}
.sc ol{list-style:none;margin-top:12px;counter-reset:n}
.sc li{counter-increment:n;display:flex;gap:10px;font-size:13px;line-height:1.5;margin-bottom:10px}
.sc li:before{content:counter(n);flex:none;width:20px;height:20px;border:1px solid #0b0b0c;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700}
@media (prefers-reduced-motion:reduce){.sc .blocks i{animation:none}}
</style>
<script>
document.addEventListener('DOMContentLoaded',function(){
var AP='SmartClassroom-SC01';
var wrap=document.querySelector('.wrap'),form=wrap.querySelector("form[action='wifisave']");
var saved=!form&&wrap.textContent.indexOf('Saving Credentials')>=0;
if(!form&&!saved){if(wrap.querySelector("form[action='/wifi']"))location.replace('/wifi');return}
document.documentElement.lang='vi';document.title='Cấu hình WiFi · Smart Classroom';
// Tên mạng do người ngoài đặt: chỉ gán bằng textContent, không bao giờ dùng innerHTML.
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e}
function add(parent){for(var i=1;i<arguments.length;i++)if(arguments[i])parent.appendChild(arguments[i]);return parent}
function button(cls,text){var b=el('button',cls,text);b.type='button';return b}
function store(v){try{if(v===undefined)return sessionStorage.getItem('sc-ssid');sessionStorage.setItem('sc-ssid',v)}catch(e){return null}}
function lock(){var s=el('span','tag');s.setAttribute('role','img');s.setAttribute('aria-label','Cần mật khẩu');
  s.innerHTML='<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 7h10v7H3zM5 7V5a3 3 0 0 1 6 0v2"/></svg>';return s} // chuỗi cố định
function cells(){var c=el('span','cells');for(var i=0;i<8;i++)add(c,el('i'));return c}
function page(now){
  var root=el('div','sc'),top=el('div','top'),body=el('div','body'),steps=el('div','steps');
  add(top,add(el('div','brand'),cells(),el('span','','SMART CLASSROOM')),el('h1','','Cấu hình WiFi cho thiết bị'),
    el('p','','Điện thoại đang nối vào WiFi riêng của thiết bị: '+AP+'. Trang này chạy ngay trên thiết bị, không cần internet.'));
  ['1. Chọn WiFi','2. Mật khẩu','3. Lưu'].forEach(function(t,i){add(steps,el('div','step'+(i<now?' done':i==now?' now':''),t))});
  add(body,steps);add(root,top,body);
  return {root:root,body:body,steps:steps,at:function(n){[].forEach.call(steps.children,function(s,i){s.className='step'+(i<n?' done':i==n?' now':'')})}};
}
if(saved){
  var p=page(2),box=el('div','ok'),list=el('ol'),name=store();
  add(box,el('div','tick','✓'),el('b','','Đã lưu cấu hình WiFi. Thiết bị đang khởi động lại.'),el('div','','Đã lưu chưa có nghĩa là thiết bị đã vào mạng. Hãy làm tiếp:'));
  ['Nối điện thoại về WiFi nhà bạn'+(name?' ('+name+')':'')+'.','Mở website Smart Classroom và đăng nhập.',
   'Thanh trạng thái hiện TRỰC TUYẾN nghĩa là thiết bị đã gửi bản tin.',
   'Nếu sau khoảng 2 phút vẫn thấy WiFi '+AP+', có thể mật khẩu sai: nối lại và nhập lại.'].forEach(function(t){add(list,el('li','',t))});
  add(p.body,box,list,el('p','note','Có thể đóng trang này.'));
  wrap.textContent='';add(wrap,p.root);return;
}
// ----- Đọc dữ liệu từ trang gốc của WiFiManager -----
var nets=[].map.call(wrap.querySelectorAll('a[data-ssid]'),function(a){
  var box=a.parentNode,q=box.querySelector('[role=img]');
  return {ssid:a.getAttribute('data-ssid'),signal:q?parseInt(q.getAttribute('aria-label'),10):0,locked:!!box.querySelector('.q.l')};
});
var failure=wrap.querySelector('.msg.D'),refresh=wrap.querySelector("form[action^='/wifi?refresh']");
var ssid=form.querySelector('#s'),pass=form.querySelector('#p');
var p=page(0),choose=el('div'),entry=el('div');
if(failure){
  var m=failure.textContent.match(/ to (.*?)(Authentication failure|AP not found|Could not connect|$)/)||[],
      why={'Authentication failure':'Sai mật khẩu. Chọn lại mạng và nhập lại.',
           'AP not found':'Không thấy mạng này. Kiểm tra router, thiết bị chỉ dùng băng 2,4 GHz.',
           'Could not connect':'Kiểm tra mật khẩu và đặt thiết bị gần router hơn.'}[m[2]]||'Kiểm tra mật khẩu và thử lại.';
  add(p.body,add(el('div','error'),el('b','','⚠ Chưa kết nối được tới '+(m[1]||'WiFi')),el('div','',why)));
}
// ----- Bước 1: chọn mạng -----
var rows=el('div'),manual=button('btn','Nhập tên mạng');
nets.forEach(function(n){
  var row=button('net'),bars=el('span','bars'),level=n.signal>=75?4:n.signal>=50?3:n.signal>=25?2:1;
  for(var i=1;i<=4;i++){var b=el('i',i<=level?'on':'');b.style.height=(2+i*3)+'px';add(bars,b)}
  add(row,bars,el('span','name',n.ssid),n.locked?lock():el('span','tag','Mở'),el('span','tag','›'));
  row.onclick=function(){open(n)};add(rows,row);
});
add(choose,el('h2','','Chọn WiFi nhà bạn'),nets.length?rows:el('p','note','Chưa thấy mạng nào. Bấm Quét lại.'),
  el('p','note','4 vạch = sóng mạnh. Ổ khóa = cần mật khẩu. Thiết bị chỉ thấy mạng 2,4 GHz.'));
var actions=el('div','row');
if(refresh){var again=refresh.querySelector('button');again.className='btn';again.textContent='Quét lại';add(actions,refresh)}
add(choose,add(actions,manual));
// ----- Bước 2: mật khẩu (dùng lại đúng ô s, p và form của thư viện) -----
var picked=el('div','picked'),pickedName=el('b'),change=button('link','Đổi');
add(picked,add(el('div'),el('small','','Mạng đã chọn'),pickedName),change);
var ssidBox=add(el('div'),el('label','label','Tên mạng (SSID)'),add(el('div','field'),ssid));
var show=button('link','Hiện');
var passBox=add(el('div'),el('label','label','Mật khẩu WiFi'),add(el('div','field'),pass,show),el('p','note','Mật khẩu chỉ được lưu trên thiết bị.'));
var openNote=el('p','note','Mạng mở, không cần mật khẩu.'),bad=el('p','bad'),send=el('button','btn main','Kết nối');
var blocks=el('div','blocks');for(var i=0;i<8;i++){var c=el('i');c.style.animationDelay=(i*0.2)+'s';add(blocks,c)}
var waitText=el('b'),wait=add(el('div','wait'),blocks,waitText,el('p','note','Giữ điện thoại ở gần thiết bị. Không rút nguồn.'));
send.type='submit';ssid.placeholder='';pass.placeholder='';
form.textContent='';add(form,ssidBox,passBox,openNote,bad,send);
add(entry,picked,form,wait);
var current=null;
function open(n){
  current=n;var locked=!n||n.locked;
  choose.hidden=true;entry.hidden=false;wait.hidden=true;bad.hidden=true;p.at(1);
  picked.hidden=!n;ssidBox.hidden=!!n;ssid.value=n?n.ssid:'';pickedName.textContent=n?n.ssid:'';
  pass.value='';pass.disabled=!locked;passBox.hidden=!locked;openNote.hidden=locked;
  (n?pass:ssid).focus();
}
function back(){choose.hidden=false;entry.hidden=true;p.at(0)}
change.onclick=back;
manual.onclick=function(){open(null)};
show.onclick=function(){var hide=pass.type==='password';pass.type=hide?'text':'password';show.textContent=hide?'Ẩn':'Hiện'};
form.addEventListener('submit',function(e){
  var problem=!ssid.value?'Nhập tên mạng.':current&&current.locked&&pass.value.length<8?'Mật khẩu WiFi có ít nhất 8 ký tự.':'';
  bad.textContent=problem;bad.hidden=!problem;
  if(problem){e.preventDefault();return}
  store(ssid.value);send.textContent='Đang kết nối…';waitText.textContent='Đang lưu và thử kết nối tới '+ssid.value+'…';wait.hidden=false;p.at(2);
});
add(p.body,choose,entry);entry.hidden=true;
if(!picked.parentNode)return;
wrap.textContent='';add(wrap,p.root);
});
</script>
)PORTAL";

} // namespace portal_page
