export const DEFAULT_LOGIN_ID = '200792';

export function getLocalDateStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createInitialData() {
  const today = getLocalDateStr(0);
  return {
    settings: { geminiApiKey: '', theme: '' },
    allowedLoginIds: [DEFAULT_LOGIN_ID],
    patients: [
      {
        id: 'p_1',
        name: 'Ezhumalai',
        ward: 'MMW',
        status: 'Admitted',
        avatarColor: '#4f46e5',
        diagnosis: 'Non erosive gastropathy',
        pastHistory: '',
        activeMeds: 'Tab. Amitriptyline (added today)'
      },
      {
        id: 'p_2',
        name: 'Parasharan',
        ward: 'MMW',
        status: 'Admitted',
        avatarColor: '#0284c7',
        diagnosis: 'DM',
        pastHistory: 'Type 2 Diabetes Mellitus',
        activeMeds: 'Insulin (6 units given post-lunch)'
      },
      {
        id: 'p_3',
        name: 'Dasthagiri',
        ward: 'MMW',
        status: 'Admitted',
        avatarColor: '#059669',
        diagnosis: 'Scrub ARDS / Pyelonephritis',
        pastHistory: '',
        activeMeds: 'Inj. Paracetamol 1 gm PRN'
      },
      {
        id: 'p_4',
        name: 'Muthiah',
        ward: 'MMW',
        status: 'Admitted',
        avatarColor: '#d97706',
        diagnosis: 'Dengue',
        pastHistory: '',
        activeMeds: 'Inj. Ceftriaxone (Day 4)'
      }
    ],
    logs: [
      {
        id: 'log_1',
        patientId: 'p_1',
        date: today,
        complaints: ['Abd Pain'],
        vitals: 'Stable',
        exam: '',
        changesToday: 'Amitriptyline added today',
        opinions: ['Ortho'],
        plan: 'To get ortho review for POP removal; F/u biopsy report'
      },
      {
        id: 'log_2',
        patientId: 'p_2',
        date: today,
        complaints: ['Nil'],
        vitals: 'Stable | CBG: Post lunch 314',
        exam: '',
        changesToday: '6 units insulin given',
        opinions: ['Ophthal'],
        plan: 'Ophthal review; To send HbA1c and FLP'
      },
      {
        id: 'log_3',
        patientId: 'p_3',
        date: today,
        complaints: ['Fever'],
        vitals: 'Stable | Temp: 101°F',
        exam: 'RS: clear; IV line: no thrombophlebitis',
        changesToday: 'Para 1 gm given',
        opinions: [],
        plan: 'To do CBC/ CRP/ Urea/ Creat/ Na/ K tomorrow'
      },
      {
        id: 'log_4',
        patientId: 'p_4',
        date: today,
        complaints: ['Nil'],
        vitals: 'Stable',
        exam: 'RS: right infrascapular minimal crepts',
        changesToday: 'Ceftriaxone (Day 4)',
        opinions: [],
        plan: 'To stop Ceftriaxone after Day 5; To do CBC/ Urea/ Creat/ TEP/ IPF tomorrow'
      }
    ],
    investigations: [
      { id: 'lab_1', patientId: 'p_1', date: today, test: 'Biopsy Report', status: 'Sent', result: '', reportImage: null },
      { id: 'lab_2', patientId: 'p_2', date: today, test: 'HbA1c', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_3', patientId: 'p_2', date: today, test: 'FLP', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_4', patientId: 'p_3', date: today, test: 'Wound Swab', status: 'Reported', result: 'Normal flora', reportImage: null },
      { id: 'lab_5', patientId: 'p_3', date: today, test: 'CBC', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_6', patientId: 'p_3', date: today, test: 'CRP', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_7', patientId: 'p_3', date: today, test: 'Urea', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_8', patientId: 'p_3', date: today, test: 'Creatinine', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_9', patientId: 'p_3', date: today, test: 'Na / K', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_10', patientId: 'p_4', date: today, test: 'CBC', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_11', patientId: 'p_4', date: today, test: 'Urea / Creat', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_12', patientId: 'p_4', date: today, test: 'TEP', status: 'Planned', result: '', reportImage: null },
      { id: 'lab_13', patientId: 'p_4', date: today, test: 'IPF', status: 'Planned', result: '', reportImage: null }
    ],
    documents: []
  };
}
