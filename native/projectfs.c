// Linux FUSE view of a selected NTFS project. All backend operations are relative
// to pinned descriptors. Never open links, device nodes or alternate data streams.
#define FUSE_USE_VERSION 31
#define _GNU_SOURCE
#include <fuse3/fuse.h>
#include <linux/openat2.h>
#include <sys/syscall.h>
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <stdio.h>
#include <sys/statvfs.h>

static int root;
static int valid(const char *p) {
    const char *part=p;
    for (;;p++) {
        if (*p=='/' || !*p) {
            size_t len=p-part;
            if(len && (p[-1]==' ' || p[-1]=='.')) return 0;
            size_t stem=strcspn(part,"./");
            if(stem==3 && (!strncasecmp(part,"con",3) || !strncasecmp(part,"prn",3) ||
                !strncasecmp(part,"aux",3) || !strncasecmp(part,"nul",3))) return 0;
            if(stem==4 && (!strncasecmp(part,"com",3) || !strncasecmp(part,"lpt",3)) &&
                part[3]>='0' && part[3]<='9') return 0;
            if(!*p)break;
            part=p+1;
        }else if((unsigned char)*p<32 || strchr("\\:<>\"|?*",*p))return 0;
    }
    return 1;
}
static int beneath(const char *p, int flags, mode_t mode) {
    if (!valid(p)) return -EPERM;
    while (*p=='/') ++p;
    struct open_how how = {.flags=flags|O_CLOEXEC, .mode=mode,
        .resolve=RESOLVE_BENEATH|RESOLVE_NO_XDEV|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS};
    int fd=syscall(SYS_openat2,root,*p?p:".",&how,sizeof(how));
    if (fd<0) return -errno;
    struct stat s;
    if (fstat(fd,&s)<0 || !(S_ISDIR(s.st_mode) || (S_ISREG(s.st_mode) && s.st_nlink==1))) {
        close(fd); return -EPERM;
    }
    return fd;
}
static int attrs(const char *p,struct stat *s,struct fuse_file_info *fi) {
    int fd=fi?(int)fi->fh:beneath(p,O_PATH,0);
    if(fd<0) return fd;
    int err=fstat(fd,s)<0?-errno:0;
    if(!fi) close(fd);
    s->st_mode &= ~(S_ISUID|S_ISGID);
    return err;
}
static int openfile(const char *p,struct fuse_file_info *fi) {
    int fd=beneath(p,fi->flags&(O_ACCMODE|O_APPEND|O_SYNC),0);
    if(fd<0) return fd;
    if((fi->flags&O_TRUNC) && ftruncate(fd,0)<0){int err=-errno;close(fd);return err;}
    fi->fh=fd; return 0;
}
static int createfile(const char *p,mode_t mode,struct fuse_file_info *fi) {
    int fd=beneath(p,O_CREAT|O_EXCL|(fi->flags&O_ACCMODE),mode&0777);
    if(fd<0) return fd;
    fi->fh=fd; return 0;
}
static int release(const char *p,struct fuse_file_info *fi){return close(fi->fh)<0?-errno:0;}
static int readfile(const char *p,char *b,size_t n,off_t off,struct fuse_file_info *fi) {
    ssize_t r=pread(fi->fh,b,n,off);return r<0?-errno:r;
}
static int writefile(const char *p,const char *b,size_t n,off_t off,struct fuse_file_info *fi) {
    ssize_t r=pwrite(fi->fh,b,n,off);return r<0?-errno:r;
}
static int resize(const char *p,off_t size,struct fuse_file_info *fi) {
    int fd=fi?(int)fi->fh:beneath(p,O_WRONLY,0);if(fd<0)return fd;
    int err=ftruncate(fd,size)<0?-errno:0;if(!fi)close(fd);return err;
}
static int chmodp(const char *p,mode_t mode,struct fuse_file_info *fi){
    int fd=fi?(int)fi->fh:beneath(p,O_RDONLY,0);if(fd<0)return fd;
    int err=fchmod(fd,mode&0777)<0?-errno:0;if(!fi)close(fd);return err;
}
static int timesp(const char *p,const struct timespec times[2],struct fuse_file_info *fi){
    int fd=fi?(int)fi->fh:beneath(p,O_RDONLY,0);if(fd<0)return fd;
    int err=futimens(fd,times)<0?-errno:0;if(!fi)close(fd);return err;
}
static int syncfile(const char *p,int data,struct fuse_file_info *fi){return fsync(fi->fh)<0?-errno:0;}
static int entries(const char *p,void *buf,fuse_fill_dir_t fill,off_t off,
                   struct fuse_file_info *fi,enum fuse_readdir_flags flags) {
    int fd=beneath(p,O_RDONLY|O_DIRECTORY,0);if(fd<0)return fd;
    DIR *dir=fdopendir(fd);if(!dir){int err=-errno;close(fd);return err;}
    if(off) seekdir(dir,off);
    struct dirent *e;
    while((e=readdir(dir))) if(valid(e->d_name) && fill(buf,e->d_name,NULL,telldir(dir),0))break;
    closedir(dir);return 0;
}
static int parent(const char *p,const char **name) {
    if(!valid(p))return -EPERM;
    const char *end=strrchr(p,'/');
    if(!end || !end[1] || !strcmp(end+1,".") || !strcmp(end+1,".."))return -EPERM;
    *name=end+1;
    char *dir=strndup(p,end-p);if(!dir)return -ENOMEM;
    int fd=beneath(dir,O_PATH|O_DIRECTORY,0);free(dir);return fd;
}
static int change(const char *p,int action,mode_t mode) {
    const char *name;int fd=parent(p,&name);if(fd<0)return fd;
    int r=action==2?mkdirat(fd,name,mode&0777):unlinkat(fd,name,action?AT_REMOVEDIR:0);
    int err=r<0?-errno:0;close(fd);return err;
}
static int mkdirp(const char *p,mode_t m){return change(p,2,m);}
static int rmdirp(const char *p){return change(p,1,0);}
static int unlinkp(const char *p){return change(p,0,0);}
static int renamep(const char *a,const char *b,unsigned flags) {
    const char *src,*dst;int s=parent(a,&src);if(s<0)return s;
    int d=parent(b,&dst);if(d<0){close(s);return d;}
    int err=renameat2(s,src,d,dst,flags)<0?-errno:0;close(d);close(s);return err;
}
static int space(const char *p,struct statvfs *s){return fstatvfs(root,s)<0?-errno:0;}
int main(int argc,char **argv){
    if(argc!=3)return 2;
    struct open_how root_how={.flags=O_PATH|O_DIRECTORY|O_CLOEXEC,.resolve=RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS};
    root=syscall(SYS_openat2,AT_FDCWD,argv[1],&root_how,sizeof(root_how));if(root<0){perror("project");return 1;}
    struct fuse_operations ops={.getattr=attrs,.readdir=entries,.open=openfile,.create=createfile,
        .release=release,.read=readfile,.write=writefile,.truncate=resize,.fsync=syncfile,.chmod=chmodp,.utimens=timesp,
        .mkdir=mkdirp,.rmdir=rmdirp,.unlink=unlinkp,.rename=renamep,.statfs=space};
    char *args[]={argv[0],"-f","-o","default_permissions,attr_timeout=0,entry_timeout=0",argv[2]};
    return fuse_main(5,args,&ops,NULL);
}
