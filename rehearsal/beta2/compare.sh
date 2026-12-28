#!/bin/bash
grep -q "^integrity ok$" "$2" || { echo "INTEGRITY NOT OK"; exit 1; }
awk 'NR==FNR{b[$1]=$2;next} {a[$1]=$2} END{bad=0; for(k in b){ if(k=="integrity"||k=="meta")continue; if(!(k in a)){print "MISSING",k;bad=1} else if(k=="first_ms"){ if(a[k]!=b[k]){print "FIRST RECORD CHANGED";bad=1} } else if(a[k]+0<b[k]+0){print "LOWER",k,b[k],"->",a[k];bad=1} else if(a[k]+0>b[k]+0)print "higher",k,b[k],"->",a[k]} ; print bad?"COMPARE-FAILED":"COMPARE-OK"; exit bad}' "$1" "$2"
