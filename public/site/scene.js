// The meeting room. One drawing with two moods: CSS shows .pub or .prv parts, and moves the mouths.
const victoria = `
<g class="who victoria">
  <path class="hair" d="M196 262c-14-150 60-214 150-212 98 2 160 74 146 214-4 40 8 74 18 96-60 22-268 24-330-2 12-26 20-58 16-96z"/>
  <path class="skin-d" d="M306 350h78v96h-78z"/>
  <path class="jacket" d="M108 700c4-150 40-230 132-262l66-26c22 34 58 34 78 0l70 26c92 34 128 112 132 262z"/>
  <path class="jacket-d" d="M454 438c92 34 128 112 132 262h-92c0-110-12-190-58-268z"/>
  <path class="shirt" d="M306 412l39 122 39-122c-20 34-56 34-78 0z"/>
  <path class="lapel" d="M306 410l-50 24 30 62-22 12 82 130 80-130-22-12 30-62-50-24-38 130z"/>
  <path class="skin" d="M244 218c0-86 42-120 102-120s102 38 102 122c0 92-44 158-102 158S244 310 244 218z"/>
  <path class="hair" d="M236 232c0-104 44-150 112-150 72 0 110 50 110 152-22-46-34-78-40-104-44 26-108 36-146 32-10 18-24 42-36 70z"/>
  <circle class="gold" cx="238" cy="298" r="15"/><circle class="gold" cx="456" cy="298" r="15"/>
  <g class="pub">
    <path class="line" d="M276 204q22-18 44-4M372 200q22-14 44 4"/>
    <path class="line eye" d="M280 236q18-20 36 0M376 236q18-20 36 0"/>
    <path class="lips mouth" d="M296 296q50 14 100 0c-6 42-30 54-50 54s-44-12-50-54z"/>
    <path class="teeth" d="M304 300q42 11 84 0l-4 14q-38 9-76 0z"/>
  </g>
  <g class="prv">
    <path class="line" d="M274 214l46-6M372 196l46 12"/>
    <ellipse class="white" cx="299" cy="242" rx="21" ry="13"/><ellipse class="white" cx="395" cy="242" rx="21" ry="13"/>
    <circle class="ink" cx="308" cy="241" r="9"/><circle class="ink" cx="404" cy="241" r="9"/>
    <path class="lid" d="M276 240q23-22 46-2l-2-10q-22-14-44 0zM372 240q23-22 46-2l-2-10q-22-14-44 0z"/>
    <path class="lips mouth" d="M312 322q34-18 72-10-6 22-34 22-26 0-38-12z"/>
  </g>
</g>`;

const greg = `
<g class="who greg">
  <path class="hair" d="M712 214c-10-104 56-152 140-148 26-18 60-6 66 14 52 14 68 74 56 140-2 14-256 14-262-6z"/>
  <path class="skin-d" d="M800 350h84v90h-84z"/>
  <path class="shirt2" d="M596 700c2-140 34-214 124-246l80-32c20 26 64 26 84 0l80 32c92 32 124 106 126 246z"/>
  <path class="shirt2-d" d="M964 454c92 32 124 106 126 246h-88c0-100-8-180-52-252z"/>
  <path class="white" d="M800 420l42 60-52 36-34-74zM884 420l-42 60 52 36 34-74z"/>
  <path class="tie" d="M826 478h34l10 30-14 14 22 178h-72l22-178-14-14z"/>
  <ellipse class="skin" cx="722" cy="246" rx="20" ry="30"/><ellipse class="skin" cx="964" cy="246" rx="20" ry="30"/>
  <path class="skin" d="M730 210c0-78 46-112 112-112s114 36 114 114c0 112-48 172-114 172s-112-62-112-174z"/>
  <path class="beard" d="M730 236c6 40 20 52 40 56 30-22 116-22 146 0 20-4 34-16 40-56 4 106-40 166-114 166s-116-60-112-166z"/>
  <path class="hair" d="M728 226c-8-92 44-140 116-138 76 0 120 44 112 138-12-34-28-56-44-70-14 14-30 6-40-6-22 22-52 16-64 2-34 10-66 34-80 74z"/>
  <path class="line thin" d="M772 270q16 10 34 2M878 272q18 8 34-2"/>
  <g class="pub">
    <path class="line" d="M766 200q20-14 40-2M878 198q20-12 40 2"/>
    <circle class="ink" cx="788" cy="236" r="9"/><circle class="ink" cx="898" cy="236" r="9"/>
    <path class="lips mouth" d="M806 316q36 10 74 0-6 26-37 26t-37-26z"/>
  </g>
  <g class="prv">
    <path class="line" d="M766 210l40-14M878 196l40 14"/>
    <circle class="white" cx="788" cy="238" r="19"/><circle class="white" cx="898" cy="238" r="19"/>
    <circle class="ink" cx="782" cy="242" r="8"/><circle class="ink" cx="892" cy="242" r="8"/>
    <path class="lips mouth" d="M812 330q32-20 64 0-10 16-32 16t-32-16z"/>
    <path class="sweat" d="M946 150q16 26 0 36-18-8 0-36z"/>
  </g>
  <g class="mug">
    <path class="mug-c" d="M1010 566h92v96q0 22-22 22h-48q-22 0-22-22z"/>
    <path class="mug-l" d="M1102 584h18q24 0 24 28t-24 28h-18"/>
    <path class="line thin" d="M1036 616h40"/>
  </g>
</g>`;

const plant = `
<g class="plant">
  <path class="leaf" d="M96 470c-60-30-76-96-62-140 40 16 66 70 62 140zM104 470c-20-90 10-150 50-180 20 60 0 130-50 180zM106 476c20-60 66-84 104-78-10 44-50 78-104 78z"/>
  <path class="pot" d="M56 470h96l-14 100H70z"/>
</g>`;

const phone = `
<g class="phone">
  <path class="shade" d="M398 742q202 34 404 0l30 40H372z"/>
  <path class="ph" d="M424 616q12-34 50-34h252q38 0 50 34l38 110q8 34-28 34H414q-36 0-28-34z"/>
  <path class="ph-d" d="M386 726q-8 34 28 34h372q36 0 28-34z"/>
  <g class="grille"><path d="M452 622h120M446 642h128M440 662h136M434 682h144M428 702h152"/></g>
  <rect class="screen" x="608" y="612" width="150" height="42" rx="6"/>
  <text class="screen-t pub" x="683" y="640" text-anchor="middle">Connected</text>
  <text class="screen-t prv" x="683" y="640" text-anchor="middle">On hold</text>
  <rect class="lamp" x="612" y="672" width="150" height="52" rx="12"/>
  <text class="star" x="687" y="722" text-anchor="middle">*</text>
</g>`;

const wall = `
<g class="room">
  <rect class="wall" width="1200" height="800"/>
  <g class="window">
    <rect class="glass" x="470" y="40" width="260" height="330"/>
    <path class="town" d="M470 370V250h44v-60h50v90h34V150h56v110h30v-40h46v150z"/>
    <circle class="sun" cx="560" cy="110" r="30"/>
    <path class="frame" d="M470 40h260v330H470zM600 40v330M470 205h260"/>
  </g>
  <g class="sign"><rect x="1000" y="70" width="170" height="104" rx="4"/><text class="pub" x="1085" y="138" text-anchor="middle">APEX</text><text class="prv small" x="1085" y="134" text-anchor="middle">help</text></g>
</g>`;

const table = `<g class="table"><path class="top" d="M0 640q600-46 1200 0v160H0z"/><path class="edge" d="M0 650q600-46 1200 0v14q-600-46-1200 0z"/></g>`;

export const scene = (label) =>
  `<svg class="scene" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMax slice" role="img" aria-label="${label}">${wall}${plant}${victoria}${greg}${table}${phone}</svg>`;
