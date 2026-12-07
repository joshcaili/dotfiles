const test = require('node:test');
const assert = require('node:assert/strict');
const { DenseGalleryPacker, GalleryIntervalIndex } = require('../src/gallery/gallery-layout.js');

function reference(width, sizes) {
    const occupied = new Set(), rectangles = [];
    for (let [w, h] of sizes) {
        w = Math.max(2, Math.min(width, Math.ceil(w))); h = Math.max(2, Math.ceil(h));
        let x = 0, y = 0;
        // Independent pixel occupancy scan; no free-rectangle state.
        let found = false;
        for (y = 0; !found; y++) for (x = 0; x <= width - w && !found; x++) {
            let clear = true;
            for (let dy = 0; dy < h && clear; dy++) for (let dx = 0; dx < w; dx++) if (occupied.has(`${x+dx},${y+dy}`)) { clear = false; break; }
            if (clear) { found = true; break; }
        }
        y--;
        rectangles.push({x,y,width:w,height:h});
        for(let dy=0;dy<h;dy++) for(let dx=0;dx<w;dx++) occupied.add(`${x+dx},${y+dy}`);
    }
    return rectangles;
}

test('maximal free rectangles match independent dense placement including backfill and clamps', () => {
    let seed = 7231;
    const random = n => ((seed = (seed * 1664525 + 1013904223) >>> 0) % n);
    for (let trial=0;trial<45;trial++) {
        const width=12+random(35), sizes=Array.from({length:35},()=>[2+random(width+10),2+random(20)]);
        const packer=new DenseGalleryPacker(width);
        assert.deepEqual(sizes.map(([w,h])=>packer.place(w,h)),reference(width,sizes));
        const minWidth=Math.min(...sizes.map(s=>Math.min(width,s[0]))),minHeight=Math.min(...sizes.map(s=>s[1]));
        const compact=new DenseGalleryPacker(width,{minWidth,minHeight});
        assert.deepEqual(sizes.map(([w,h])=>compact.place(w,h)),packer.rectangles);
    }
});

test('incremental placement equals a complete pack and viewport index finds tall overlapping cards', () => {
    const sizes=[[20,2000],[50,20],[30,15],[65,25],[5,4000],[10,7]];
    const p=new DenseGalleryPacker(100),records=[];
    for(const [width,height] of sizes) records.push({key:String(records.length),order:records.length,rect:p.place(width,height)});
    const index=new GalleryIntervalIndex(records);
    for(const [top,bottom] of [[0,1],[100,130],[1900,2100],[3000,3100],[9000,9200]]) {
        assert.deepEqual(index.query(top,bottom).map(r=>r.key).sort(),records.filter(r=>r.rect.y<bottom&&r.rect.y+r.rect.height>top).map(r=>r.key).sort());
    }
});
