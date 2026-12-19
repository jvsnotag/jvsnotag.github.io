/* Inspect a chart without changing its filters, committing a selection or
   sending data off-device. The points use SVG units, including for GPS. */
(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory();
  else root.SwitchbackCharts=factory();
})(globalThis,function(){
  'use strict';
  const attached=new WeakSet();
  const NS='http://www.w3.org/2000/svg';
  function group(points,scatter) {
    if (!Array.isArray(points)) return [];
    const valid=points.filter(p=>Number.isFinite(p?.x)&&Number.isFinite(p.y)&&typeof p.label==='string');
    if (scatter) return valid.map(p=>[p]);
    const sets=new Map();
    for (const p of valid) {
      if (!sets.has(p.x)) sets.set(p.x,[]);
      sets.get(p.x).push(p);
    }
    return [...sets.values()].sort((a,b)=>a[0].x-b[0].x);
  }
  function nearest(groups,scatter,x,y,scaleX=1,scaleY=1) {
    if (scatter) {
      let best=Infinity, index=0;
      for(let i=0;i<groups.length;i++) {
        const p=groups[i][0], dist=((x-p.x)*scaleX)**2+((y-p.y)*scaleY)**2;
        if(dist<best) {best=dist;index=i;}
      }
      return index;
    }
    let a=0,b=groups.length-1;
    while(a<b) {
      const i=(a+b)>>>1;
      if(x>(groups[i][0].x+groups[i+1][0].x)/2) a=i+1;
      else b=i;
    }
    return a;
  }
  function attach(svg) {
    if (attached.has(svg)) return;
    const scatter=svg.hasAttribute('data-scatter');
    let groups;
    try {groups=group(JSON.parse(svg.dataset.points),scatter);} catch {return;}
    if (!groups.length) return;
    attached.add(svg);
    const readout=document.createElement('div');
    readout.className='sb-readout';
    const reading=document.createElement('span');
    reading.className='sb-reading';
    readout.append(reading);
    svg.after(readout);
    const layer=document.createElementNS(NS,'g');
    layer.setAttribute('class','sb-crosshair');
    layer.setAttribute('aria-hidden','true');
    svg.append(layer);
    svg.setAttribute('tabindex','0');
    svg.setAttribute('role','slider');
    svg.setAttribute('aria-valuemin','1');
    svg.setAttribute('aria-valuemax',String(groups.length));
    const top=Number(svg.dataset.top)||0,bottom=Number(svg.dataset.bottom)||svg.viewBox.baseVal.height;
    let current=-1;
    // The slider remains the single tab stop. Touch users can step through
    // individual readings even when multiple samples share a screen pixel.
    function stepButton(label,delta) {
      const button=document.createElement('button');
      button.type='button';
      button.tabIndex=-1;
      button.setAttribute('aria-label',label);
      button.title=label+(delta<0?' (←)':' (→)');
      button.addEventListener('click',()=>{
        show(current+delta);
        svg.focus({preventScroll:true});
      });
      return button;
    }
    let previous,position,next;
    if (groups.length>1) {
      const controls=document.createElement('span');
      controls.className='sb-steps';
      previous=stepButton('Previous point',-1);
      next=stepButton('Next point',1);
      position=document.createElement('span');
      position.setAttribute('aria-hidden','true');
      controls.append(previous,position,next);
      readout.append(controls);
    }
    function show(index) {
      index=Math.max(0,Math.min(groups.length-1,index));
      if (index===current) return;
      current=index;
      const points=groups[index];
      const label=points.map(p=>p.label).join('   ·   ');
      reading.textContent=label;
      if (position) {
        previous.disabled=index===0;
        next.disabled=index===groups.length-1;
        position.textContent=(index+1)+' of '+groups.length;
      }
      svg.setAttribute('aria-valuenow',String(index+1));
      svg.setAttribute('aria-valuetext',position?label+', '+position.textContent:label);
      layer.replaceChildren();
      if(!scatter){
        const line=document.createElementNS(NS,'line');
        line.setAttribute('x1',points[0].x);line.setAttribute('x2',points[0].x);
        line.setAttribute('y1',top);line.setAttribute('y2',bottom);
        layer.append(line);
      }
      for (const p of points) {
        const dot=document.createElementNS(NS,'circle');
        dot.setAttribute('cx',p.x);dot.setAttribute('cy',p.y);dot.setAttribute('r',5);
        layer.append(dot);
      }
    }
    function inspect(event) {
      if(event.type!=='click' && event.isPrimary===false) return;
      const matrix=svg.getScreenCTM();
      if(!matrix || !matrix.a || !matrix.d) return;
      const {x,y}=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
      show(nearest(groups,scatter,x,y,matrix.a,matrix.d));
    }
    svg.addEventListener('pointermove',e=>{if(e.pointerType!=='touch') inspect(e);});
    svg.addEventListener('click',inspect);
    svg.addEventListener('keydown',e=>{
      const step=e.shiftKey?10:1;
      const next=({ArrowLeft:current-step,ArrowDown:current-step,ArrowRight:current+step,ArrowUp:current+step,
        Home:0,End:groups.length-1,PageDown:current-10,PageUp:current+10})[e.key];
      if (!Number.isFinite(next)) return;
      e.preventDefault();show(next);
    });
    show(scatter?0:groups.length-1);
  }
  function bind(root) {
    root.querySelectorAll('svg[data-inspect]').forEach(attach);
  }
  return {bind,group,nearest};
});
