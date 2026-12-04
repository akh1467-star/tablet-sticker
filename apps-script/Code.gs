// 태블릿 스티커 자동 입력: 시트 쓰기 연결용 구글 앱스 스크립트
// script.google.com 새 프로젝트에 붙여넣고, SECRET을 Render의 APPS_SCRIPT_SECRET과 같은 값으로 바꾼 뒤
// 배포 → 새 배포 → 웹 앱 (실행: 나, 액세스: 모든 사용자)로 배포하세요.
const SECRET = 'PUT_SECRET_HERE';

function doPost(e) {
  try {
    const b = JSON.parse(e.postData.contents);
    if (!SECRET || SECRET.indexOf('PUT_') === 0 || b.secret !== SECRET) return out({ error: 'bad_secret' });
    const sh = SpreadsheetApp.openById(String(b.sheetId)).getSheetByName(String(b.tab));
    if (!sh) return out({ error: 'no_tab' });
    const nameCol = Number(b.nameCol), mdmCol = Number(b.mdmCol), mgtCol = Number(b.mgtCol);
    const results = [];
    (b.rows || []).slice(0, 60).forEach(function (r) {
      const row = Number(r.row), mdm = String(r.mdm || ''), mgt = String(r.mgt || '');
      if (!(row >= 2) || !/^\d{6}$/.test(mdm) || !/^\d+(-\d+){3,}$/.test(mgt)) { results.push({ row: row, ok: false, reason: 'bad_value' }); return; }
      // 줄이 밀렸을 때 엉뚱한 학생 줄에 쓰지 않도록 이름을 먼저 확인
      const name = String(sh.getRange(row, nameCol).getDisplayValue()).replace(/\s+/g, '');
      if (name !== String(r.name || '').replace(/\s+/g, '')) { results.push({ row: row, ok: false, reason: 'name_mismatch' }); return; }
      sh.getRange(row, mdmCol).setValue(mdm);
      sh.getRange(row, mgtCol).setNumberFormat('@').setValue(mgt);
      results.push({ row: row, ok: null, mdm: mdm, mgt: mgt });
    });
    SpreadsheetApp.flush();
    results.forEach(function (x) {
      if (x.ok !== null) return;
      const a = String(sh.getRange(x.row, mdmCol).getDisplayValue()), c = String(sh.getRange(x.row, mgtCol).getDisplayValue());
      x.ok = a === x.mdm && c === x.mgt;
      if (!x.ok) x.reason = 'verify_failed';
    });
    return out({ ok: true, results: results });
  } catch (err) {
    return out({ error: 'failed', message: String(err).slice(0, 300) });
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
