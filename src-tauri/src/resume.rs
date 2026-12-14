//! Only known-size, hash-verified files may be resumed.
pub fn valid_range(header:Option<&str>,offset:u64,total:u64)->bool{
 if offset>=total{return false;}
 let Some(s)=header.and_then(|s|s.strip_prefix("bytes "))else{return false;};
 let Some((range,size))=s.split_once('/')else{return false;};
 let Some((start,end))=range.split_once('-')else{return false;};
 start.parse::<u64>().ok()==Some(offset)&&end.parse::<u64>().ok()==Some(total-1)&&size.parse::<u64>().ok()==Some(total)
}
#[cfg(test)]mod tests{use super::*;#[test]fn exact_range(){assert!(valid_range(Some("bytes 100-199/200"),100,200));for x in ["bytes 0-199/200","bytes 100-198/200","bytes 100-199/201","bytes 100-199/*","junk"]{assert!(!valid_range(Some(x),100,200));}assert!(!valid_range(None,100,200));}}
