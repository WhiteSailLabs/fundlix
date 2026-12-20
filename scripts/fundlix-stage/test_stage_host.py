import io,json,os,subprocess,tarfile,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import stage_host as s

class Preflight(unittest.TestCase):
    def setUp(self):
        wd=tempfile.TemporaryDirectory(dir=Path(__file__).parent); self.addCleanup(wd.cleanup)
        self.p=Path(wd.name)
    def pg(self,d):
        p=self.p/"pgenv"
        p.write_text("export OPEN_ETF_AGENT_RUNTIME_STORE=postgres\nOPEN_ETF_AGENT_RUNTIME_DATABASE_URL='"+d+
                     "'\nUNTRUSTED='should not appear'\n")
        p.chmod(0o600)
        return dict(pgEnvironment=p,postgres=dict(host="127.0.0.1",server="127.0.0.1",port=5432,user="stage_bot",db="stage"))
    def test_stage_url_is_bound_loopback_read_only_and_secrets_not_printed(self):
        d="postgresql://stage_bot:dummy@127.0.0.1:5432/stage"
        e=s.pg_environment(self.pg(d));self.assertEqual(e[s.DSN],d)
        self.assertNotIn("UNTRUSTED",e);self.assertNotIn("OPENAI_API_KEY",e)
        for broken in (d.replace("127.0.0.1","production"),d.replace("/stage","/wrong"),d.replace("stage_bot","postgres"),
                       d+"?options=-csearch_path=else"):
            with self.assertRaisesRegex(s.H.Block,"STAGE_PG_ENDPOINT_SCOPE"):s.pg_environment(self.pg(broken))
    def test_missing_report_dir_created_private_empty_and_existing_evidence_preserved(self):
        batch=self.p/"batch";batch.mkdir()
        frozen=batch/"tasks.json";frozen.write_bytes(b"frozen bytes")
        s.ensure_reports(batch)
        reports=batch/"reports"; stat=reports.stat()
        self.assertEqual(stat.st_mode&0o777,0o700);self.assertEqual(list(reports.iterdir()),[])
        answer=reports/"fixture.report.json";answer.write_text("original test artifact")
        s.ensure_reports(batch)
        self.assertEqual(answer.read_text(),"original test artifact")
        self.assertEqual(stat.st_ino,reports.stat().st_ino)
        self.assertEqual(frozen.read_bytes(),b"frozen bytes")
    def test_reports_file_symlink_and_insecure_directory_never_replaced(self):
        batch=self.p/"batch";batch.mkdir();reports=batch/"reports"
        reports.write_bytes(b"untouched")
        with self.assertRaisesRegex(s.H.Block,"OBSERVER_REPORT_DIRECTORY_UNSAFE"):s.ensure_reports(batch)
        self.assertEqual(reports.read_bytes(),b"untouched");reports.unlink()
        other=self.p/"other";other.mkdir(mode=0o700);reports.symlink_to(other,target_is_directory=True)
        with self.assertRaisesRegex(s.H.Block,"OBSERVER_REPORT_DIRECTORY_UNSAFE"):s.ensure_reports(batch)
        self.assertTrue(reports.is_symlink());self.assertEqual(list(other.iterdir()),[]);reports.unlink()
        reports.mkdir();reports.chmod(0o755)
        with self.assertRaisesRegex(s.H.Block,"OBSERVER_REPORT_DIRECTORY_UNSAFE"):s.ensure_reports(batch)
        self.assertEqual(reports.stat().st_mode&0o777,0o755)
    def test_wrong_file_mode_denied(self):
        c=self.pg("postgresql://stage_bot:dummy@127.0.0.1/stage");c["pgEnvironment"].chmod(0o644)
        with self.assertRaises(s.H.Block):s.pg_environment(c)
    def test_validated_module_bytes_cant_change_or_add_dependency(self):
        root=self.p/"app";root.mkdir()
        paths={"dist/src/research-cli.mjs":b"fixture","node_modules/pkg/index.mjs":b"package",
               "package.json":b"{}","package-lock.json":b"{}","release.receipt":b"fixture"}
        for name,data in paths.items():
            dest=root/name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data)
        tar=self.p/"app.tar.gz"
        with tarfile.open(tar,"w:gz") as obj:
            for name in ("dist","node_modules","release.receipt","package.json","package-lock.json"):obj.add(root/name,arcname=name)
        s.verify_install(root,tar)
        extra=root/"node_modules/payload.js";extra.write_bytes(b"wrong")
        with self.assertRaisesRegex(s.H.Block,"UNEXPECTED_INSTALLED_FILE"):s.verify_install(root,tar)
        extra.unlink(); (root/"dist/src/research-cli.mjs").write_bytes(b"modified")
        with self.assertRaisesRegex(s.H.Block,"INSTALLED_CONTENT_MISMATCH"):s.verify_install(root,tar)
    def test_readback_never_enters_provider_handoff(self):
        with patch.object(s,"private",return_value={}),patch.object(s,"pg_environment",return_value={}), \
                patch.object(s,"process",return_value=(0,b'{"secret":"fake raw original"}')), \
                patch.object(s,"provider_key",side_effect=AssertionError("must not call")), \
                patch.object(s.os,"geteuid",return_value=11),patch.object(s.sys,"stdout",new_callable=io.StringIO) as out:
            self.assertEqual(s.main(["read","cli","research","run","report"]),0)
            self.assertEqual(out.getvalue(),"")
    def test_prepare_budget_mismatch_returns_only_integers_before_pg_or_broker(self):
        with patch.object(s,"private",return_value={}),patch.object(s.os,"geteuid",return_value=11), \
                patch.object(s,"binding_for",side_effect=s.H.VersionBudgetMismatch(200,100)), \
                patch.object(s,"pg_environment") as pg,patch.object(s,"provider_key") as broker, \
                patch.object(s.sys,"stdout",new_callable=io.StringIO) as out:
            self.assertEqual(s.main(["prepare","bundle.json"]),2)
            self.assertEqual(s.H.decode(out.getvalue()),dict(code="STAGE_VERSION_BUDGET_MISMATCH",
                frozenVersionBudget=200,registeredVersionBudget=100))
            pg.assert_not_called();broker.assert_not_called()
    def test_exact_legacy_broker_protocol_checks_stage_prod_metadata_and_final_marker(self):
        good=(b"SSH_OK CLI_090200f_OK TLS_OK OPENBAO_UNSEALED\n"
              b"STAGE_READ_200 PROD_READ_403 METADATA_403 CERT_LOGIN_OK\nAUTH_CHECK_OK\n")
        opts=dict(python="a",officialRunner="b")
        with patch.object(s,"strict",side_effect=lambda x:x):
            with patch.object(s,"run",return_value=(0,good)):s.open_bao_check(opts)
            for code,body in ((1,good),(0,b"AUTH_CHECK_OK"),(0,b"not a trusted result"),
                    (0,good.replace(b"PROD_READ_403",b"PROD_READ_200")),
                    (0,good.replace(b"METADATA_403",b"METADATA_200")),
                    (0,good.replace(b"TLS_OK",b"TLS_FAIL")),
                    (0,good.replace(b"OPENBAO_UNSEALED",b"OPENBAO_SEALED")),
                    (0,good+b"AUTH_CHECK_OK\n"),(0,good+b"PROD_READ_200\n")):
                with patch.object(s,"run",return_value=(code,body)):
                    with self.assertRaisesRegex(s.H.Block,"^EXISTING_STAGE_AUTH_REQUIRED$"):s.open_bao_check(opts)
    def test_only_explicit_broker_rejection_attests_pre_native_for_exact_attempt(self):
        argv=(dict(askTimeout=3),self.p,"node",["run","ask"],{},"a"*40,"frozen-run","b"*64)
        with patch.object(s,"run") as native:
            with patch.object(s,"provider_key",side_effect=s.H.Block("EXISTING_STAGE_HANDOFF_REQUIRED")):
                with self.assertRaises(s.NoNativeLaunch) as e:s.invoke_native(*argv)
                self.assertEqual(e.exception.attestation,dict(schema="fundlix-stage-submit-local@1",state="never-launched",
                    reason="STAGE_BROKER_REFUSED",candidateSha="a"*40,runId="frozen-run",attempt="b"*64))
            for err in (subprocess.TimeoutExpired("private",3),ValueError("unexpected broker protocol"),s.H.Block("UNRECOGNIZED")):
                with patch.object(s,"provider_key",side_effect=err):
                    with self.assertRaises(type(err)):s.invoke_native(*argv)
            native.assert_not_called()
        with patch.object(s,"provider_key",return_value=b"fixture"),patch.object(s,"run",side_effect=s.H.Block("EXISTING_STAGE_HANDOFF_REQUIRED")):
            with self.assertRaises(s.H.Block):s.invoke_native(*argv)
    def test_native_stdout_cannot_forge_attestation(self):
        with patch.object(s,"private",return_value={}),patch.object(s,"pg_environment",return_value={}), \
                patch.object(s,"process",return_value=(0,b'{"state":"never-launched","runId":"spoof"}')), \
                patch.object(s.os,"geteuid",return_value=11),patch.object(s.sys,"stdout",new_callable=io.StringIO) as out:
            self.assertEqual(s.main(["submit","cli","research","run","ask"]),0)
            self.assertEqual(out.getvalue(),"{}")
    def test_broker_key_is_never_traversed_via_argv_env_or_stdout(self):
        from cryptography.hazmat.primitives import hashes,serialization
        from cryptography.hazmat.primitives.asymmetric import padding
        from base64 import b64decode,b64encode
        def mock(argv,env=s.BASE,data=None,timeout=10):
            self.assertEqual(argv,["python","runner","handoff"])
            self.assertNotIn("OPENAI_API_KEY",env)
            key=serialization.load_der_public_key(b64decode(data))
            b=key.encrypt(b"SYNTHETIC_BROKER_ROLE",padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=None))
            return 0,b64encode(b)+b"\n"
        with patch.object(s,"strict",side_effect=lambda x:x),patch.object(s,"run",side_effect=mock):
            self.assertEqual(s.provider_key(dict(python="python",officialRunner="runner")),b"SYNTHETIC_BROKER_ROLE\n")
if __name__=="__main__": unittest.main()
