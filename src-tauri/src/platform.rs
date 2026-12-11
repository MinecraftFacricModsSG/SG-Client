//! Shared Minecraft platform mapping. Unix release candidates require real
//! credential, runtime and game-launch validation before public activation.
use std::path::{Path,PathBuf};
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub(crate) enum Platform { WindowsX64, MacIntel, MacArm, LinuxX64 }
impl Platform {
 pub(crate) fn detect(os:&str,arch:&str)->Option<Self>{match(os,arch){("windows","x86_64")=>Some(Self::WindowsX64),("macos","x86_64")=>Some(Self::MacIntel),("macos","aarch64")=>Some(Self::MacArm),("linux","x86_64")=>Some(Self::LinuxX64),_=>None}}
 pub(crate) fn current()->Option<Self>{Self::detect(std::env::consts::OS,std::env::consts::ARCH)}
 pub(crate) fn minecraft_os(self)->&'static str{match self{Self::WindowsX64=>"windows",Self::MacIntel|Self::MacArm=>"osx",Self::LinuxX64=>"linux"}}
 pub(crate) fn runtime_key(self)->&'static str{match self{Self::WindowsX64=>"windows-x64",Self::MacIntel=>"mac-os",Self::MacArm=>"mac-os-arm64",Self::LinuxX64=>"linux"}}
 pub(crate) fn native_extension(self,extension:&str)->bool{match self{Self::WindowsX64=>extension.eq_ignore_ascii_case("dll"),Self::MacIntel|Self::MacArm=>extension.eq_ignore_ascii_case("dylib")||extension.eq_ignore_ascii_case("jnilib"),Self::LinuxX64=>extension.eq_ignore_ascii_case("so")}}
 pub(crate) fn classpath_separator(self)->&'static str{if self==Self::WindowsX64{";"}else{":"}}
 pub(crate) fn matches_arch(self,arch:&str)->bool{if self==Self::MacArm{matches!(arch,"arm64"|"aarch64")}else{matches!(arch,"x64"|"x86_64"|"amd64")}}
 pub(crate) fn matches_rule(self,name:Option<&str>,arch:Option<&str>,has_version:bool)->bool{!has_version&&name.map_or(true,|n|n==self.minecraft_os())&&arch.map_or(true,|a|self.matches_arch(a))}
 pub(crate) fn console_java(self,java:&Path)->PathBuf{if self==Self::WindowsX64{java.with_file_name("java.exe")}else{java.to_owned()}}
 pub(crate) fn runtime_java(self,root:&Path)->PathBuf{match self{Self::WindowsX64=>root.join("bin/javaw.exe"),Self::MacIntel|Self::MacArm=>{let p=root.join("jre.bundle/Contents/Home/bin/java");if p.is_file(){p}else{root.join("bin/java")}},Self::LinuxX64=>root.join("bin/java")}}
}
#[cfg(test)]mod tests{use super::*;
 #[test]fn supported_targets(){for(os,arch,key,mc,sep)in [("windows","x86_64","windows-x64","windows",";"),("macos","x86_64","mac-os","osx",":"),("macos","aarch64","mac-os-arm64","osx",":"),("linux","x86_64","linux","linux",":")]{let p=Platform::detect(os,arch).unwrap();assert_eq!(p.runtime_key(),key);assert_eq!(p.minecraft_os(),mc);assert_eq!(p.classpath_separator(),sep);}assert!(Platform::detect("linux","aarch64").is_none());}
 #[test]fn platform_rules_do_not_mix_intel_arm_or_os(){let p=Platform::MacArm;assert!(p.matches_rule(Some("osx"),Some("arm64"),false));assert!(!p.matches_rule(Some("osx"),Some("x86_64"),false));assert!(!p.matches_rule(Some("windows"),None,false));assert!(!p.matches_rule(None,None,true));}
 #[test]fn native_extensions(){assert!(Platform::WindowsX64.native_extension("DLL"));assert!(Platform::MacArm.native_extension("dylib"));assert!(Platform::LinuxX64.native_extension("so"));assert!(!Platform::LinuxX64.native_extension("dll"));}
 #[test]fn java_paths(){let root=Path::new("runtime");assert_eq!(Platform::WindowsX64.runtime_java(root),root.join("bin/javaw.exe"));assert_eq!(Platform::LinuxX64.runtime_java(root),root.join("bin/java"));assert_eq!(Platform::WindowsX64.console_java(&root.join("bin/javaw.exe")),root.join("bin/java.exe"));assert_eq!(Platform::MacArm.console_java(&root.join("bin/java")),root.join("bin/java"));}
}
